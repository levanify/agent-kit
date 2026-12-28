"use strict";
const work = document.getElementById("work"),
  statusLine = document.getElementById("status"),
  heading = document.querySelector("h1");
const node = (tag, text, klass) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (klass) n.className = klass;
  return n;
};
const row = (...parts) => {
  const r = node("div", null, "row");
  r.append(...parts);
  return r;
};
const button = (text, click, klass) => {
  const b = node("button", text, klass);
  b.onclick = () => run(click);
  return b;
};
function input(label, value = "") {
  const i = node("input");
  i.value = value;
  i.placeholder = label;
  i.setAttribute("aria-label", label);
  return i;
}
const select = (label, entries, id, change) => {
  const s = node("select");
  s.setAttribute("aria-label", label);
  for (const option of entries)
    s.add(new Option(option.name, option.id, false, option.id === id));
  s.onchange = () => run(() => change(s.value));
  return s;
};
function say(message, error = false) {
  statusLine.textContent = message;
  statusLine.dataset.alert = error ? "yes" : "no";
}
let writable = false,
  brainId,
  serial = 0,
  active = true,
  busy = false,
  dirty = false,
  loaded = false,
  args = {},
  host = {},
  reload,
  receive,
  interval,
  timer;
const pending = new Map();
const post = (message) =>
  parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Error("No confirmation. Refresh before trying again."));
    }, 30000);
    pending.set(id, (message) => {
      clearTimeout(timeout);
      if (message.error) {
        work.replaceChildren();
        reject(Error("Connection unavailable. Check access and reopen."));
      } else resolve(message.result);
    });
    post({ id, method, params });
  });
}
async function tool(name, params) {
  const result = await request("tools/call", { name, arguments: params });
  if (!active) throw Error("Panel closed");
  return unpack(result);
}
function unpack(result) {
  writable = result._meta?.kit?.writable === true;
  if (result._meta?.brain?.id) brainId = result._meta.brain.id;
  const text = result.content?.find((c) => c.type === "text")?.text || "";
  if (result.isError) {
    if (!/conflict|stale|changed|revision|clash/i.test(text))
      work.replaceChildren();
    throw Error(text || "Unable to open this item.");
  }
  return text;
}
async function data(name, params) {
  return JSON.parse(await tool(name, params));
}
function context(selection) {
  if (host.updateModelContext)
    request("ui/update-model-context", {
      content: [{ type: "text", text: JSON.stringify(selection) }],
    }).catch(() => {});
}
async function run(fn) {
  if (!active || busy) return;
  busy = true;
  work.inert = true;
  try {
    await fn();
  } catch (e) {
    say(e.message || "Could not load this item.", true);
  } finally {
    busy = false;
    work.inert = false;
  }
}
function watch(fn) {
  clearInterval(interval);
  interval = setInterval(() => {
    if (
      !document.hidden &&
      !dirty &&
      !busy &&
      !work.contains(document.activeElement)
    )
      run(fn);
  }, 5500);
}
function boot(onOpen, onReload) {
  receive = onOpen;
  reload = onReload;
  document.querySelector("#refresh").onclick = () =>
    run(async () => {
      dirty = false;
      await reload();
    });
  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.jsonrpc !== "2.0" || !active)
      return;
    const m = event.data;
    if (!m.method) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    } else if (m.method === "ui/notifications/tool-input" && !loaded)
      args = m.params?.arguments || {};
    else if (m.method === "ui/notifications/tool-result" && !loaded) {
      loaded = true;
      run(() => receive(unpack(m.params)));
    } else if (m.method === "ui/notifications/host-context-changed")
      applyTheme(m.params);
    else if (m.method === "ui/resource-teardown") {
      active = false;
      clearInterval(interval);
      clearTimeout(timer);
      work.replaceChildren();
      heading.textContent = "";
      say("");
      post({ id: m.id, result: {} });
    }
  });
  function applyTheme(info) {
    if (["light", "dark"].includes(info?.theme))
      document.documentElement.style.colorScheme = info.theme;
  }
  request("ui/initialize", {
    appInfo: { name: "Agent Kit", version: "0.1.0-beta.1" },
    protocolVersion: "2026-01-26",
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
  })
    .then((info) => {
      host = info.hostCapabilities || {};
      applyTheme(info.hostContext);
      post({ method: "ui/notifications/initialized" });
    })
    .catch(() => say("Open in a compatible chat.", true));
}
