/**
 * The two boxes on Contacts and instructions (/app/guide-edit.js), with a Bold and a Heading button (David, 2026-12-27).
 * The page works without it: the boxes are plain text areas, and the marks (guide-text.ts) can be typed. With it, each box
 * shows bold as bold and a heading as a heading, and the hidden text area behind it gets the marks, so what is sent and
 * kept is plain text either way.
 *
 * - A page pasted from Google Docs or a web page keeps its bold, headings, lists and links, and nothing else.
 * - The browser never gets pasted HTML: it is read, turned into marks, and drawn again from those.
 * - Too much text is said while typing and is not sent, so nothing is cut or lost.
 */
export const GUIDE_EDIT_JS = `"use strict";
(function () {
  var BLOCK = /^(DIV|P|H[1-6]|LI|UL|OL|TABLE|TR|BLOCKQUOTE|PRE|SECTION|ARTICLE|HEADER|FOOTER|MAIN|DL|DT|DD)$/;
  var SKIP = /^(STYLE|SCRIPT|TITLE|HEAD|TEMPLATE)$/;
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function inline(s) { return esc(s).replace(/\\*\\*(\\S(?:.*?\\S)?)\\*\\*/g, "<b>$1</b>"); }
  function toHtml(marks) {
    return marks.split("\\n").map(function (l) {
      return /^# +\\S/.test(l) ? "<h3>" + esc(l.replace(/^# +/, "").replace(/\\*\\*/g, "")) + "</h3>" : "<div>" + (inline(l) || "<br>") + "</div>";
    }).join("");
  }
  // Reads a box, or something pasted, as text with marks. In a pasted page a line break in the source is only a space.
  function toMarks(root, pasted) {
    var lines = [], cur = null;
    function put(text, bold) {
      cur = cur || { head: false, runs: [] };
      var last = cur.runs[cur.runs.length - 1];
      if (last && last.bold === bold) last.text += text; else cur.runs.push({ text: text, bold: bold });
    }
    function end() { if (cur) lines.push(cur); cur = null; }
    function walk(node, bold, head) {
      if (node.nodeType === 3) {
        var t = node.nodeValue.replace(/\\u00a0/g, " ");
        if (pasted) {
          t = t.replace(/\\s+/g, " ");
          if (t === " " && !cur) return;
          if (t) put(t, bold);
        } else t.split("\\n").forEach(function (part, i) { if (i) { put("", bold); end(); } if (part) put(part, bold); });
        if (head && cur) cur.head = true;
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      var tag = node.nodeName, block = BLOCK.test(tag);
      if (SKIP.test(tag)) return;
      if (tag === "BR") { put("", bold); end(); return; }
      if (block) end();
      if (/^H[1-6]$/.test(tag)) head = true;
      var css = /font-weight:\\s*(\\w+)/i.exec((node.getAttribute && node.getAttribute("style")) || "");
      if (/^(B|STRONG)$/.test(tag)) bold = true;
      if (css) bold = css[1].toLowerCase() === "bold" || Number(css[1]) >= 600;
      if (tag === "LI") put(node.parentNode && node.parentNode.nodeName === "OL" ? Array.prototype.indexOf.call(node.parentNode.children, node) + 1 + ". " : "\\u2022 ", false);
      if (/^T[DH]$/.test(tag) && cur) put("  ", false);
      // A list item's or a cell's own paragraph stays on its line.
      Array.prototype.forEach.call(node.childNodes, function (c) {
        if (/^(LI|TD|TH)$/.test(tag) && c.nodeName === "P") Array.prototype.forEach.call(c.childNodes, function (d) { walk(d, bold, head); });
        else walk(c, bold, head);
      });
      if (tag === "A") {
        var to = node.getAttribute("href") || "", said = node.textContent.trim();
        if (/^https?:/i.test(to) && to.replace(/^https?:\\/\\/|\\/$/gi, "") !== said.replace(/^https?:\\/\\/|\\/$/gi, "")) put(" (" + to + ")", bold);
      }
      if (block) end();
    }
    walk(root, false, false);
    end();
    return lines.map(function (l) {
      var all = l.runs.map(function (r) { return r.text; }).join("");
      if (l.head) return all.trim() ? "# " + all.trim() : "";
      return l.runs.map(function (r) {
        var core = r.text.trim();
        return r.bold && core ? r.text.replace(core, function () { return "**" + core + "**"; }) : r.text;
      }).join("");
    }).join("\\n");
  }
  function command(name, value) { document.execCommand(name, false, value); }

  function start(area) {
    var label = document.querySelector('label[for="' + area.id + '"]');
    var bar = document.createElement("div"), box = document.createElement("div"), over = document.createElement("p");
    var max = Number(area.getAttribute("maxlength")), maxLines = Number(area.dataset.lines);
    bar.className = "fmt";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", label.textContent + " style");
    label.id = label.id || area.id + "-l";
    box.className = "rich";
    box.contentEditable = "true";
    box.setAttribute("role", "textbox");
    box.setAttribute("aria-multiline", "true");
    box.setAttribute("aria-labelledby", label.id);
    box.dataset.ph = area.placeholder;
    box.style.minHeight = area.rows * 1.4 + 1 + "em";
    over.className = "error";
    over.setAttribute("role", "alert");
    over.hidden = true;
    function button(words, tap) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = words;
      b.setAttribute("aria-pressed", "false");
      // The words picked in the box stay picked.
      b.addEventListener("mousedown", function (e) { e.preventDefault(); });
      b.addEventListener("click", function () {
        if (document.activeElement !== box) box.focus();
        firstLine();
        tap();
        changed();
        look();
      });
      bar.append(b);
      return b;
    }
    // An emptied box starts again with one ordinary line, the cursor in it: not none, and not the old first line's heading.
    function firstLine(cleared) {
      if (box.textContent || box.children.length > (cleared ? 1 : 0)) return;
      box.innerHTML = "<div><br></div>";
      getSelection().collapse(box.firstChild, 0);
    }
    function headed() {
      var at = getSelection().anchorNode;
      at = at && (at.nodeType === 1 ? at : at.parentNode);
      at = at && at.closest("h1,h2,h3,h4,h5,h6");
      return !!at && box.contains(at);
    }
    var bold = button("Bold", function () { if (!headed()) command("bold"); });
    var heading = button("Heading", function () { command("formatBlock", headed() ? "<div>" : "<h3>"); });
    heading.className = "fmt-h";
    bold.className = "fmt-b";
    function look() {
      var at = getSelection().anchorNode, here = !!at && box.contains(at), h = here && headed();
      heading.setAttribute("aria-pressed", String(h));
      bold.disabled = h;
      bold.setAttribute("aria-pressed", String(here && !h && document.queryCommandState("bold")));
    }
    function tooLong() {
      var text = area.value.trim(), more = Array.from(text).length - max, rows = text.split("\\n").length - maxLines;
      over.hidden = more <= 0 && rows <= 0;
      var words = more > 0 ? "This is " + more.toLocaleString("en-US") + (more === 1 ? " letter" : " letters") + " too long. Shorten it to save."
        : rows > 0 ? "This is " + rows + (rows === 1 ? " line" : " lines") + " too long. Shorten it to save." : "";
      if (over.textContent !== words) over.textContent = words;
      return !over.hidden;
    }
    function blank() { box.classList.toggle("blank", !area.value.trim() && box.children.length < 2 && !box.querySelector("h3")); }
    function changed() {
      area.value = toMarks(box, false);
      blank();
      tooLong();
    }
    function draw() {
      box.innerHTML = area.value.trim() ? toHtml(area.value) : "<div><br></div>";
      blank();
      tooLong();
    }
    box.addEventListener("input", function (e) {
      if (/^delete/.test(e.inputType)) firstLine(true);
      changed();
    });
    // Only what is kept can be put in: no italics, underline or colours that would be gone after Save.
    box.addEventListener("beforeinput", function (e) {
      if (/^format(?!Bold)/.test(e.inputType) || (e.inputType === "formatBold" && headed())) e.preventDefault();
    });
    box.addEventListener("drop", function (e) { e.preventDefault(); });
    box.addEventListener("paste", function (e) {
      e.preventDefault();
      var html = e.clipboardData.getData("text/html"), text = e.clipboardData.getData("text/plain").replace(/\\r\\n?/g, "\\n");
      if (html) text = toMarks(new DOMParser().parseFromString(html, "text/html").body, true) || text;
      text = text.replace(/^\\n+|\\n+$/g, "").replace(/\\n{3,}/g, "\\n\\n");
      if (!text) return;
      command("insertHTML", text.indexOf("\\n") < 0 && !/^# /.test(text) ? inline(text) : toHtml(text));
      changed();
    });
    label.addEventListener("click", function (e) { e.preventDefault(); box.focus(); });
    document.addEventListener("selectionchange", look);
    area.form.addEventListener("submit", function (e) {
      if (!tooLong()) return;
      e.preventDefault();
      over.scrollIntoView({ block: "center" });
    });
    // The browser may put typed words back into the hidden box after Back.
    window.addEventListener("pageshow", function () { if (toMarks(box, false).trim() !== area.value.trim()) draw(); });
    area.hidden = true;
    area.after(bar, over, box);
    draw();
  }
  document.execCommand("defaultParagraphSeparator", false, "div");
  document.execCommand("styleWithCSS", false, "false");
  Array.prototype.forEach.call(document.querySelectorAll("textarea[data-rich]"), start);
})();
`;
