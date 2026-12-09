# The wall's display helper on Windows (David, 2026-12-09), in place of the Pi's wlopm, /dev/input and squeekboard.
# Started and kept by the screen service (src/screen-windows.ts); not meant to be run by hand, though it can be:
# type a command and press Enter. It must run in the signed-in wall user's session (a logon task), not as a
# service: only there can it switch the screen, see touches and find the touch keyboard.
#
# One command per line on stdin, exactly one line back on stdout:
#   ping      -> pong
#   read      -> on | off | dimmed | unknown   (Windows' own console display state, as last reported to this helper)
#   on        -> ok                            (asks the screen on; read afterwards to see whether it took)
#   off       -> ok                            (asks the screen off; read afterwards to see whether it took)
#   input     -> N                             (touches, clicks and keys seen since start, not counting this helper's own wake)
#   osk       -> visible | hidden | none       (the touch keyboard)
#   osk-hide  -> ok | none
# Anything else -> error unknown command. It exits when stdin closes.
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class MantelDisplay {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; }

  [DllImport("user32.dll")] static extern IntPtr RegisterPowerSettingNotification(IntPtr h, ref Guid g, int flags);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();

  const uint WM_SYSCOMMAND = 0x0112, SC_MONITORPOWER = 0xF170, SC_CLOSE = 0xF060;
  const int WM_POWERBROADCAST = 0x0218, PBT_POWERSETTINGCHANGE = 0x8013;
  static Guid DisplayState = new Guid("6fe69556-704a-47a0-8f24-c28d936fda47"); // GUID_CONSOLE_DISPLAY_STATE

  static volatile int state = -1; // 0 off, 1 on, 2 dimmed, -1 not reported yet
  static long inputs = 0;
  static uint lastInput = 0;
  static uint injectedAt = 0;
  static bool injected = false;
  static readonly object gate = new object();

  class PowerWindow : Form {
    protected override void WndProc(ref Message m) {
      if (m.Msg == WM_POWERBROADCAST && m.WParam.ToInt32() == PBT_POWERSETTINGCHANGE && m.LParam != IntPtr.Zero) {
        // POWERBROADCAST_SETTING: a 16-byte GUID, a 4-byte length, then the data (a DWORD here).
        Guid g = (Guid)Marshal.PtrToStructure(m.LParam, typeof(Guid));
        if (g == DisplayState) state = Marshal.ReadInt32(m.LParam, 20);
      }
      base.WndProc(ref m);
    }
  }

  static PowerWindow window;

  static void PollInput(object _) {
    LASTINPUTINFO i = new LASTINPUTINFO();
    i.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref i)) return;
    lock (gate) {
      if (i.dwTime == lastInput) return;
      lastInput = i.dwTime;
      // The wake below moves the pointer, which Windows counts as input: that one is not a touch.
      if (injected && unchecked(i.dwTime - injectedAt) < 1500) return;
      inputs++;
    }
  }

  static void Wake() {
    SetThreadExecutionState(0x2); // ES_DISPLAY_REQUIRED, once
    window.Invoke((MethodInvoker)delegate { SendMessage(window.Handle, WM_SYSCOMMAND, (IntPtr)SC_MONITORPOWER, (IntPtr)(-1)); });
    // Since Windows 8 the call above alone often leaves the screen dark; a one-pixel pointer move there and back wakes it.
    INPUT[] move = new INPUT[2];
    move[0].type = 0; move[0].mi.dx = 1; move[0].mi.dwFlags = 0x0001;
    move[1].type = 0; move[1].mi.dx = -1; move[1].mi.dwFlags = 0x0001;
    lock (gate) { injected = true; injectedAt = GetTickCount(); }
    SendInput(2, move, Marshal.SizeOf(typeof(INPUT)));
  }

  static void Sleep() {
    window.Invoke((MethodInvoker)delegate { SendMessage(window.Handle, WM_SYSCOMMAND, (IntPtr)SC_MONITORPOWER, (IntPtr)2); });
  }

  static string Keyboard(bool hide) {
    IntPtr h = FindWindow("IPTip_Main_Window", null);
    if (h == IntPtr.Zero) return "none";
    if (hide) { PostMessage(h, WM_SYSCOMMAND, (IntPtr)SC_CLOSE, IntPtr.Zero); return "ok"; }
    bool disabled = (GetWindowLong(h, -16) & 0x08000000) != 0; // GWL_STYLE, WS_DISABLED
    return IsWindowVisible(h) && !disabled ? "visible" : "hidden";
  }

  static string Answer(string cmd) {
    switch (cmd) {
      case "ping": return "pong";
      case "read": { int s = state; return s == 0 ? "off" : s == 1 ? "on" : s == 2 ? "dimmed" : "unknown"; }
      case "on": Wake(); return "ok";
      case "off": Sleep(); return "ok";
      case "input": lock (gate) { return inputs.ToString(); }
      case "osk": return Keyboard(false);
      case "osk-hide": return Keyboard(true);
      default: return "error unknown command";
    }
  }

  public static void Run() {
    ManualResetEvent ready = new ManualResetEvent(false);
    Thread ui = new Thread(delegate () {
      window = new PowerWindow();
      window.ShowInTaskbar = false;
      IntPtr h = window.Handle; // creates the (never shown) window
      RegisterPowerSettingNotification(h, ref DisplayState, 0); // DEVICE_NOTIFY_WINDOW_HANDLE; Windows answers with the state now
      ready.Set();
      Application.Run(new ApplicationContext());
    });
    ui.IsBackground = true;
    ui.SetApartmentState(ApartmentState.STA);
    ui.Start();
    ready.WaitOne();
    LASTINPUTINFO first = new LASTINPUTINFO();
    first.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (GetLastInputInfo(ref first)) lastInput = first.dwTime;
    System.Threading.Timer poll = new System.Threading.Timer(PollInput, null, 250, 250);
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string reply;
      try { reply = Answer(line.Trim()); } catch (Exception e) { reply = "error " + e.GetType().Name; }
      Console.Out.WriteLine(reply);
      Console.Out.Flush();
    }
    poll.Dispose();
  }
}
'@
[MantelDisplay]::Run()
