/**
 * A fake Google (token host and Smart Device Management) and a fake Tuya cloud, for HomeSession tests.
 * Every value here is made up. The fake Tuya checks each request's signature the way Tuya documents it,
 * so a signing mistake fails the tests instead of passing against a fake that accepts anything.
 */
import { createHash, createHmac } from "node:crypto";
import { Response as MfResponse } from "miniflare";

export const PROJECT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
export const CLIENT_ID = "123456789012-abcdefghijklmnop0123456789.apps.googleusercontent.com";
export const CLIENT_SECRET = "GOCSPX-test-secret-value";
export const TUYA_ID = "testaccessid0123456";
export const TUYA_SECRET = "testaccesssecret0123456789abcdef";
const HOSTS = new Set(["oauth2.googleapis.com", "smartdevicemanagement.googleapis.com", "openapi.tuyaus.com"]);

export interface HomeSeen {
  host: string;
  method: string;
  path: string;
  search: string;
  body: string;
  headers: Record<string, string>;
}

function thermostat(id: string, label: string, over: Record<string, unknown> = {}) {
  return {
    name: `enterprises/${PROJECT}/devices/${id}`,
    type: "sdm.devices.types.THERMOSTAT",
    traits: {
      "sdm.devices.traits.Info": { customName: label },
      "sdm.devices.traits.Connectivity": { status: "ONLINE" },
      "sdm.devices.traits.Settings": { temperatureScale: "FAHRENHEIT" },
      "sdm.devices.traits.Temperature": { ambientTemperatureCelsius: 20.5 },
      "sdm.devices.traits.Humidity": { ambientHumidityPercent: 41 },
      "sdm.devices.traits.ThermostatMode": { mode: "HEAT", availableModes: ["HEAT", "COOL", "HEATCOOL", "OFF"] },
      "sdm.devices.traits.ThermostatEco": { mode: "OFF", availableModes: ["OFF", "MANUAL_ECO"], heatCelsius: 16.5, coolCelsius: 27 },
      "sdm.devices.traits.ThermostatHvac": { status: "HEATING" },
      "sdm.devices.traits.ThermostatTemperatureSetpoint": { heatCelsius: 20 },
      ...over,
    },
    parentRelations: [{ parent: `enterprises/${PROJECT}/structures/s1/rooms/r1`, displayName: `${label} room` }],
  };
}

export class FakeHome {
  seen: HomeSeen[] = [];
  delayMs = 30;
  generation = 0;
  refreshCalls = 0;
  /** Codes the fake Google accepts. */
  goodCode = "good-nest-code-0123456789";
  /** After this, every refresh is refused, as when the family removes Mantel's access. */
  revoked = false;
  /** The API answers 401 to the current access token (as Google does once it expires early). */
  expireNow = false;
  devices: any[] = [thermostat("dev-upstairs-0001", "Upstairs"), thermostat("dev-downstairs-01", "Downstairs")];
  commands: { name: string; body: any }[] = [];
  /** A read right after a command still shows the old value, as Google sometimes does. */
  lagReads = false;
  sdmStatus: number | null = null;
  /** Google refuses Eco with FAILED_PRECONDITION, as some models do in some states. */
  ecoRefused = false;

  tuyaTokens = 0;
  tuyaTokenGen = 0;
  /** The fake Tuya answers this code for every non-token call (1010 = token invalid). */
  tuyaFailCode: number | null = null;
  tuyaFailOnce = false;
  tuyaDevices: any[] = [
    { id: "ebtuyaoutdoor0001", name: "Outdoor lights", online: true, category: "cz", status: [{ code: "switch_1", value: false }, { code: "countdown_1", value: 0 }] },
    { id: "ebtuyaside0000002", name: "Side light", online: true, category: "kg", status: [{ code: "switch_led", value: true }] },
    { id: "ebtuyaxmas0000003", name: "Xmas plug", online: false, category: "cz", status: [{ code: "switch_1", value: false }] },
    { id: "ebtuyaplug0000004", name: "Smart plug", online: false, category: "cz", status: [] },
  ];
  tuyaCommands: { id: string; body: any }[] = [];

  get access(): string {
    return `nest-access-${this.generation}`;
  }
  /** Google keeps one refresh token per grant; a refresh does not change it. */
  refreshToken = "nest-refresh-0";
  get tuyaAccess(): string {
    return `tuyaaccesstoken${this.tuyaTokenGen}`;
  }
  /** Tokens as HomeSession stores them, for seeding. */
  tokens(expiresInMs: number) {
    return { refreshToken: this.refreshToken, accessToken: this.access, expiresAt: Date.now() + expiresInMs };
  }

  handles(host: string): boolean {
    return HOSTS.has(host);
  }

  handle = async (request: Request): Promise<MfResponse> => {
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => (headers[k] = v));
    this.seen.push({ host: url.host, method: request.method, path: url.pathname, search: url.search, body, headers });
    await new Promise((r) => setTimeout(r, this.delayMs));
    if (url.host === "oauth2.googleapis.com") return this.#token(url, body);
    if (url.host === "smartdevicemanagement.googleapis.com") return this.#sdm(request, url, body);
    return this.#tuya(request, url, body, headers);
  };

  #token(url: URL, body: string): MfResponse {
    if (url.pathname !== "/token") return new MfResponse("not found", { status: 404 });
    const form = new URLSearchParams(body);
    if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return MfResponse.json({ error: "invalid_client" }, { status: 401 });
    if (form.get("grant_type") === "authorization_code") {
      if (form.get("code") !== this.goodCode) return MfResponse.json({ error: "invalid_grant" }, { status: 400 });
      this.generation++;
      this.refreshToken = `nest-refresh-${this.generation}`;
      return MfResponse.json({ access_token: this.access, refresh_token: this.refreshToken, expires_in: 3599, token_type: "Bearer" });
    }
    if (form.get("grant_type") === "refresh_token") {
      this.refreshCalls++;
      if (this.revoked || form.get("refresh_token") !== this.refreshToken) return MfResponse.json({ error: "invalid_grant", error_description: "leak-check-google" }, { status: 400 });
      this.generation++;
      this.expireNow = false;
      // Google keeps the same refresh token and sends no new one.
      return MfResponse.json({ access_token: this.access, expires_in: 3599, token_type: "Bearer" });
    }
    return MfResponse.json({ error: "unsupported_grant_type" }, { status: 400 });
  }

  async #sdm(request: Request, url: URL, body: string): Promise<MfResponse> {
    if (request.headers.get("Authorization") !== `Bearer ${this.access}` || this.expireNow) return MfResponse.json({ error: { status: "UNAUTHENTICATED", message: "leak-check-sdm" } }, { status: 401 });
    if (this.sdmStatus !== null) return MfResponse.json({ error: { status: "INTERNAL", message: "leak-check-sdm" } }, { status: this.sdmStatus });
    const path = url.pathname.replace(/^\/v1\//, "");
    if (request.method === "GET" && path === `enterprises/${PROJECT}/devices`) return MfResponse.json({ devices: this.devices });
    const device = this.devices.find((d) => d.name === path);
    if (request.method === "GET" && device) return MfResponse.json(device);
    const cmd = /^(.+):executeCommand$/.exec(path);
    if (request.method === "POST" && cmd) {
      const target = this.devices.find((d) => d.name === cmd[1]);
      if (!target) return MfResponse.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
      const parsed = JSON.parse(body);
      this.commands.push({ name: cmd[1]!, body: parsed });
      const traits = target.traits;
      if (parsed.command.includes("Setpoint") && traits["sdm.devices.traits.ThermostatEco"].mode === "MANUAL_ECO") {
        return MfResponse.json({ error: { status: "FAILED_PRECONDITION", message: "leak-check-eco" } }, { status: 400 });
      }
      if (parsed.command === "sdm.devices.commands.Fan.SetTimer" && !traits["sdm.devices.traits.Fan"]) {
        return MfResponse.json({ error: { status: "FAILED_PRECONDITION", message: "leak-check-fan" } }, { status: 400 });
      }
      if (parsed.command === "sdm.devices.commands.ThermostatEco.SetMode" && this.ecoRefused) {
        return MfResponse.json({ error: { status: "FAILED_PRECONDITION", message: "leak-check-eco-off" } }, { status: 400 });
      }
      if (!this.lagReads) {
        if (parsed.command === "sdm.devices.commands.ThermostatEco.SetMode") traits["sdm.devices.traits.ThermostatEco"].mode = parsed.params.mode;
        else if (parsed.command === "sdm.devices.commands.Fan.SetTimer")
          traits["sdm.devices.traits.Fan"] =
            parsed.params.timerMode === "ON"
              ? { timerMode: "ON", timerTimeout: new Date(Date.now() + parseInt(parsed.params.duration, 10) * 1000).toISOString() }
              : { timerMode: "OFF" };
        else if (parsed.command.endsWith("SetMode")) traits["sdm.devices.traits.ThermostatMode"].mode = parsed.params.mode;
        else traits["sdm.devices.traits.ThermostatTemperatureSetpoint"] = { ...traits["sdm.devices.traits.ThermostatTemperatureSetpoint"], ...parsed.params };
      }
      return MfResponse.json({});
    }
    return MfResponse.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
  }

  /** Tuya's documented signature: HMAC-SHA256(client_id + access_token + t + method\nsha256(body)\n\npath?sortedquery), upper-case hex. */
  #signatureOk(request: Request, url: URL, body: string, headers: Record<string, string>, token: string): boolean {
    const keys = [...url.searchParams.keys()].sort();
    const path = keys.length ? `${url.pathname}?${keys.map((k) => `${k}=${url.searchParams.get(k)}`).join("&")}` : url.pathname;
    const toSign = `${request.method}\n${createHash("sha256").update(body).digest("hex")}\n\n${path}`;
    const want = createHmac("sha256", TUYA_SECRET).update(TUYA_ID + token + headers.t + toSign).digest("hex").toUpperCase();
    return headers.client_id === TUYA_ID && headers.sign_method === "HMAC-SHA256" && headers.sign === want && !("secret" in headers);
  }

  #tuya(request: Request, url: URL, body: string, headers: Record<string, string>): MfResponse {
    const reply = (result: unknown) => MfResponse.json({ success: true, result, t: Date.now() });
    const refuse = (code: number) => MfResponse.json({ success: false, code, msg: "leak-check-tuya", t: Date.now() });
    if (url.pathname === "/v1.0/token") {
      if (!this.#signatureOk(request, url, body, headers, "")) return refuse(1004);
      this.tuyaTokens++;
      this.tuyaTokenGen++;
      return reply({ access_token: this.tuyaAccess, expire_time: 7200, refresh_token: "tuyarefresh", uid: "bay0000000000000" });
    }
    if (headers.access_token !== this.tuyaAccess) return refuse(1010);
    if (!this.#signatureOk(request, url, body, headers, this.tuyaAccess)) return refuse(1004);
    if (this.tuyaFailCode !== null) {
      const code = this.tuyaFailCode;
      if (this.tuyaFailOnce) this.tuyaFailCode = null;
      if (code === 1010) this.tuyaTokenGen++;
      return refuse(code);
    }
    if (request.method === "GET" && url.pathname === "/v1.0/iot-01/associated-users/devices") {
      return reply({ devices: this.tuyaDevices, has_more: false, last_row_key: "" });
    }
    const cmd = /^\/v1\.0\/iot-03\/devices\/([A-Za-z0-9]+)\/commands$/.exec(url.pathname);
    if (request.method === "POST" && cmd) {
      const d = this.tuyaDevices.find((x) => x.id === cmd[1]);
      if (!d) return refuse(1106);
      if (!d.online) return refuse(2001);
      const parsed = JSON.parse(body);
      this.tuyaCommands.push({ id: d.id, body: parsed });
      for (const c of parsed.commands) {
        const s = d.status.find((x: any) => x.code === c.code);
        if (s) s.value = c.value;
      }
      return reply(true);
    }
    return refuse(1108);
  }

  tuyaCalls(): HomeSeen[] {
    return this.seen.filter((s) => s.host === "openapi.tuyaus.com");
  }
  sdmCalls(): HomeSeen[] {
    return this.seen.filter((s) => s.host === "smartdevicemanagement.googleapis.com");
  }
}
