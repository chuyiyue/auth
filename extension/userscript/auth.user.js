// ==UserScript==
// @name         auth 验证码填充
// @namespace    urn:chuyiyue:auth-userscript
// @version      27.01.01.1
// @description  通过 auth MCP 查找、复制和填充验证码
// @icon         https://raw.githubusercontent.com/chuyiyue/auth/feat/auth-workers-v0.1/web/apps/auth/public/images/brand/icon-default-192.png
// @icon64       https://raw.githubusercontent.com/chuyiyue/auth/feat/auth-workers-v0.1/web/apps/auth/public/images/brand/icon-default-192.png
// @match        https://*/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @sandbox      DOM
// @inject-into  content
// @connect      *
// @downloadURL  https://raw.githubusercontent.com/chuyiyue/auth/feat/auth-workers-v0.1/extension/userscript/auth.user.js
// @updateURL    https://raw.githubusercontent.com/chuyiyue/auth/feat/auth-workers-v0.1/extension/userscript/auth.user.js
// ==/UserScript==

(() => {
    "use strict";
    if (window.top !== window.self || location.protocol !== "https:") return;

    const CONFIG = "auth.config";
    const BINDINGS = "auth.bindings";
    const LAUNCHER_POSITION = "auth.launcherPosition";
    const LAUNCHER_HIDDEN = "auth.launcherHidden";
    const hostname = location.hostname.toLowerCase().replace(/\.$/, "");
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const metadata = new Map();
    const failures = {
        not_found: "条目不可读，请检查授权或刷新条目",
        vault_unavailable: "验证码库暂时不可用",
        audit_unavailable: "MCP 无法记录审计，请稍后重试",
        unsupported_entry: "MCP 不支持此验证码条目",
        invalid_params: "MCP 拒绝此请求参数",
    };
    let requestId = 0;

    function endpoint(value) {
        try {
            const url = new URL(value);
            const local = ["localhost", "127.0.0.1"].includes(url.hostname);
            if ((url.protocol === "https:" || (local && url.protocol === "http:")) &&
                !url.username && !url.password && !/[?#]/.test(url.href)) return url.href;
        } catch {
            // The settings form uses a single error for invalid addresses.
        }
        throw new Error("需要 HTTPS 地址或本地 HTTP 地址，且无凭据、查询参数或片段");
    }

    function config() {
        const stored = GM_getValue(CONFIG, null);
        if (typeof stored?.url !== "string" || typeof stored.token !== "string" ||
            !stored.token || /\s/.test(stored.token)) return null;
        try {
            return { url: endpoint(stored.url), token: stored.token };
        } catch {
            return null;
        }
    }

    function sameConfig(left, right) {
        return left?.url === right?.url && left?.token === right?.token;
    }

    function rpc(settings, method, params) {
        const url = endpoint(settings.url);
        const id = ++requestId;
        const failure = (message) => new Error(message);
        return new Promise((resolve, reject) => {
            const network = () => reject(failure("MCP 网络请求失败，请检查网络和脚本权限"));
            const timeout = () => reject(failure("MCP 连接超时"));
            const watchdog = setTimeout(() => {
                timeout();
                request?.abort();
            }, 12000);
            let request;
            try {
                request = GM_xmlhttpRequest({
                    method: "POST",
                    url,
                    anonymous: true,
                    redirect: "error",
                    timeout: 12000,
                    headers: {
                        "Authorization": `Bearer ${settings.token}`,
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                        "Origin": new URL(url).origin,
                    },
                    data: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
                    onerror() { clearTimeout(watchdog); network(); },
                    onabort() { clearTimeout(watchdog); network(); },
                    ontimeout() { clearTimeout(watchdog); timeout(); },
                    onload(response) {
                        clearTimeout(watchdog);
                        if (response.finalUrl && response.finalUrl !== url) {
                            reject(failure("MCP 地址发生跳转，请填写最终地址"));
                            return;
                        }
                        let body;
                        try { body = JSON.parse(response.responseText); } catch {}
                        if (response.status === 401) {
                            reject(failure("MCP 令牌无效、已过期或已撤销"));
                        } else if (response.status === 403) {
                            reject(failure(body?.error?.code === "MCP_DISABLED" ?
                                "MCP 已关闭，请在 auth 设置中开启" : "MCP 拒绝访问，请检查地址和权限"));
                        } else if (response.status === 429) {
                            reject(failure("MCP 请求过多，请稍后重试"));
                        } else if (response.status < 200 || response.status >= 300) {
                            reject(failure(`MCP 请求失败（HTTP ${response.status}）`));
                        } else if (body?.jsonrpc !== "2.0" || body.id !== id || body.error || !body.result) {
                            reject(failure("MCP 返回了无效的协议响应"));
                        } else {
                            resolve(body.result);
                        }
                    },
                });
            } catch {
                clearTimeout(watchdog);
                network();
            }
        });
    }

    async function tool(settings, name, args = {}) {
        const result = await rpc(settings, "tools/call", { name, arguments: args });
        if (result.isError) {
            const reason = result.structuredContent?.error;
            throw new Error(Object.hasOwn(failures, reason) ? failures[reason] : "MCP 工具调用失败");
        }
        if (!result.structuredContent) throw new Error("MCP 工具返回了无效数据");
        return result.structuredContent;
    }

    let cachedConfig;
    function list(settings, name, args = {}) {
        if (!sameConfig(settings, cachedConfig)) {
            metadata.clear();
            cachedConfig = settings;
        }
        const key = JSON.stringify([name, args]);
        const found = metadata.get(key);
        if (found && found.expires > Date.now()) return found.promise;
        const record = { expires: Date.now() + 60000, promise: tool(settings, name, args) };
        metadata.set(key, record);
        if (metadata.size > 64) metadata.delete(metadata.keys().next().value);
        record.promise.catch(() => {
            if (metadata.get(key) === record) metadata.delete(key);
        });
        return record.promise;
    }

    async function readCode(settings, entry, next = false) {
        const started = Date.now();
        const data = await tool(settings, "get_code", { entryId: entry.id, sourceId: entry.sourceId });
        if (!sameConfig(settings, config())) throw new Error("MCP 配置已变更，请重试");
        const code = next ? data.nextCode : data.code;
        const deadline = Number.isFinite(data.secondsRemaining) ? started + data.secondsRemaining * 1000 : null;
        if (typeof code !== "string" || !/^[0-9A-Z]{4,10}$/.test(code)) {
            throw new Error(next ? "此条目暂无下一码" : "MCP 返回了无效验证码");
        }
        if (!next && deadline !== null && deadline <= Date.now()) throw new Error("当前码已过期，请重试");
        return { code, deadline };
    }

    const bindings = () => GM_getValue(BINDINGS, {});
    const sameEntry = (a, b) => a?.id === b?.id && a?.sourceId === b?.sourceId;
    const entryName = (entry) => entry.issuer || entry.account || "未命名条目";
    const bareHost = hostname.replace(/^www\./, "");
    const brandLabel = /^([a-z0-9-]+)\.(?:com|org|net|edu|gov|me|cn|de|fr|co\.uk|com\.cn|com\.au)$/
        .exec(bareHost)?.[1];

    function matchesIssuer(entry) {
        const issuer = entry.issuer.trim().toLowerCase();
        const domain = issuer.replace(/^https:\/\//, "").replace(/\/$/, "").replace(/^www\./, "");
        return domain === bareHost || issuer === brandLabel;
    }

    async function matchEntry(settings) {
        if (!settings) return;
        const stored = bindings();
        const bound = Object.hasOwn(stored, hostname) ? stored[hostname] : null;
        if (bound?.url) {
            try {
                if (endpoint(bound.url) === settings.url) return bound;
            } catch {
                // An invalid old binding can be replaced from the panel.
            }
        }
        const result = await list(settings, "list_entries", { limit: 100 });
        let entries = result.entries;
        if (result.truncated) {
            // The API caps each search at 100. Without the full set, avoid
            // treating a single result from the first page as an unambiguous match.
            if (!sameConfig(settings, config())) return;
            const searches = [...new Set([bareHost, brandLabel].filter(Boolean))];
            const pages = await Promise.all(searches.map((query) =>
                list(settings, "list_entries", { limit: 100, query })));
            if (pages.some((page) => page.truncated)) return;
            entries = pages.flatMap((page) => page.entries);
        }
        const matches = entries.filter(matchesIssuer);
        if (matches.length && matches.every((entry) => sameEntry(entry, matches[0]))) return matches[0];
    }

    const otpHint = /(?:^|[^a-z])(?:otp|totp|2fa|mfa|one[\s_-]*time|(?:verification|security|auth(?:entication)?|sms)[\s_-]*code|passcode)(?:[^a-z]|$)|验证码|驗證碼|动态码/iu;
    const hint = (input) => [
        input.name, input.id, input.placeholder, input.getAttribute("aria-label"),
        ...Array.from(input.labels || [], (label) => label.textContent),
    ].filter(Boolean).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2");

    function visible(input) {
        if (!input.isConnected || input.matches(":disabled, [readonly], [inert]") || input.closest("[inert]")) return false;
        if (!["text", "tel", "number", "password", "search"].includes(input.type)) return false;
        const rect = input.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(input).visibility === "visible";
    }

    const numeric = (input) => ["numeric", "decimal", "tel"].includes(input.inputMode) || input.type === "tel";
    const explicit = (input) => input.autocomplete.split(/\s+/).includes("one-time-code") || otpHint.test(hint(input));
    const groupHint = (node) => node instanceof HTMLElement && otpHint.test(
        [node.id, node.className, node.getAttribute("aria-label")].filter(Boolean).join(" "),
    );

    function segments(input) {
        if (input.maxLength !== 1) return [input];
        let parent = input.parentElement;
        for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
            const fields = Array.from(parent.querySelectorAll("input")).filter(visible);
            if (fields.length < 4) continue;
            if (fields.length > 10 || fields.some((field) => field.maxLength !== 1)) return [];
            if (fields.some(explicit) || groupHint(parent) || fields.every(numeric)) return fields;
        }
        return [];
    }

    function findFields(preferred) {
        const inputs = Array.from(document.querySelectorAll("input")).filter(visible);
        if (preferred && inputs.includes(preferred)) {
            inputs.splice(inputs.indexOf(preferred), 1);
            inputs.unshift(preferred);
        }
        for (const input of inputs) {
            if (!explicit(input) && input.maxLength !== 1 &&
                !(numeric(input) && input.maxLength >= 4 && input.maxLength <= 8)) continue;
            const fields = segments(input);
            if (fields.length && (!preferred || fields.includes(preferred))) return fields;
        }
        return [];
    }

    function fill(fields, code) {
        if (fields.length > 1 && fields.length !== code.length ||
            fields.length === 1 && fields[0].maxLength >= 0 && fields[0].maxLength < code.length ||
            fields.some((input) => input.type === "number" && !/^\d+$/.test(code))) return false;
        fields.forEach((input, index) => {
            if (!visible(input)) return;
            valueSetter.call(input, fields.length === 1 ? code : code[index]);
            input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        });
        return fields.every((input, index) =>
            input.value === (fields.length === 1 ? code : code[index]));
    }

    function node(tag, text, className) {
        const element = document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function button(text, action, className) {
        const element = node("button", text, className);
        element.type = "button";
        element.addEventListener("click", (event) => {
            if (event.isTrusted) action(element);
        });
        return element;
    }

    function brand() {
        const logo = node("span", "O", "logo");
        logo.setAttribute("aria-hidden", "true");
        return logo;
    }

    function launcherIcon() {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 192 192");
        svg.setAttribute("aria-hidden", "true");
        const ring = document.createElementNS(ns, "path");
        ring.setAttribute("fill", "#fff");
        ring.setAttribute("fill-rule", "evenodd");
        ring.setAttribute("stroke", "#1c1c1c");
        ring.setAttribute("stroke-width", "4.3");
        ring.setAttribute("d", "M154 96 A58 59 0 1 1 38 96 A58 59 0 1 1 154 96 Z M118 96 A22 25 0 1 1 74 96 A22 25 0 1 1 118 96 Z");
        const shield = document.createElementNS(ns, "path");
        shield.setAttribute("fill", "#c36fff");
        shield.setAttribute("stroke", "#1c1c1c");
        shield.setAttribute("stroke-width", "4");
        shield.setAttribute("stroke-linejoin", "round");
        shield.setAttribute("d", "M28 45 Q40 44 51 39 Q61 45 73 47 L71 70 Q70 84 47 93 Q25 83 26 68 Z");
        svg.append(ring, shield);
        return svg;
    }

    const styles = `
        :host { all:initial !important; position:fixed !important; inset:0 !important; z-index:2147483647 !important;
            pointer-events:none !important; color-scheme:light dark !important }
        * { box-sizing:border-box }
        .surface, dialog { --paper:#fbfafc; --card:#fff; --ink:#242029; --muted:#615a68; --line:#e4dce9;
            --accent:#9610d6; --wash:#f4e9fa; --danger:#a12d45; --switch-off:#0000001f; color:var(--ink);
            font:14px/1.5 system-ui, sans-serif; pointer-events:auto }
        @media (prefers-color-scheme:dark) {
            .surface, dialog { --paper:#211b25; --card:#2b2331; --ink:#f7effa; --muted:#c1b4ca;
                --line:#46394d; --accent:#dfa7ff; --wash:#382244; --danger:#ff9cb0; --switch-off:#ffffff29 }
        }
        dialog { width:min(480px, calc(100vw - 24px)); max-width:none; max-height:calc(100dvh - 24px);
            padding:0; border:1px solid var(--line); border-radius:24px; background:var(--paper);
            box-shadow:0 24px 90px #210f3240 }
        dialog::backdrop { background:#1e142857 }
        header { display:flex; align-items:center; gap:10px; padding:16px 20px; border-bottom:1px solid var(--line);
            background:var(--card) }
        header strong { font-size:22px; letter-spacing:-.04em }
        .logo { display:inline-grid; place-items:center; width:30px; height:30px; border-radius:10px;
            color:white; background:#9610d6; font:bold 21px/1 system-ui }
        .spacer { flex:1 }
        main { padding:18px 20px 20px }
        h2 { font-size:17px; margin:0 0 10px }
        p { margin:0 }
        small,.muted,label { color:var(--muted) }
        label { display:grid; gap:5px }
        button, input, select { font:inherit; color:inherit; border:1px solid var(--line); border-radius:10px }
        button { cursor:pointer; padding:6px 10px; background:var(--card); white-space:nowrap }
        button:hover { background:var(--wash) }
        button:disabled { opacity:.55; cursor:default }
        button:focus-visible,input:focus-visible,select:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
        input,select { width:100%; min-width:0; background:var(--card); padding:8px 10px }
        .primary { background:#9610d6; color:white; border-color:transparent }
        .primary:hover { background:#810bb9 }
        .selected { background:var(--wash); border-color:var(--accent); color:var(--accent) }
        .row { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
        .filters { display:grid; grid-template-columns:1fr 1fr; gap:8px }
        .stack { display:grid; gap:12px }
        .stack > * { min-width:0 }
        .entries { display:grid; grid-template-columns:minmax(0,1fr); grid-auto-rows:68px; gap:6px; max-height:min(220px, 32vh); overflow:auto; padding:3px }
        .entry { text-align:left; display:grid; grid-template-columns:minmax(0,1fr) auto;
            align-items:center; column-gap:10px; overflow:hidden; padding:8px 11px }
        .entry > * { overflow:hidden; text-overflow:ellipsis }
        .entry small:nth-child(even) { text-align:right; max-width:110px }
        .tags { display:flex; gap:4px; justify-content:flex-end; max-width:110px }
        .tags span { border-radius:12px; color:var(--accent); background:var(--wash); padding:1px 7px;
            overflow:hidden; text-overflow:ellipsis }
        .code { color:var(--accent); font:bold 25px/1.2 monospace; letter-spacing:2px }
        .actions p:empty, .code:empty, main > p:empty, .entries:empty { display:none }
        .status { min-height:21px; overflow-wrap:anywhere }
        .error { color:var(--danger) }
        .actions { border-top:1px solid var(--line); padding-top:12px; display:grid; gap:8px; overflow-wrap:anywhere }
        .launcher-option { display:flex; align-items:center; justify-content:space-between; gap:12px;
            padding:12px 0 0; border-top:1px solid var(--line); color:var(--ink); cursor:pointer }
        .launcher-toggle { appearance:none; display:flex; flex:none; align-items:center; width:40px; height:24px;
            margin:0; padding:2px; border:0; border-radius:12px; background:var(--switch-off); cursor:pointer }
        .launcher-toggle::before { content:""; width:20px; height:20px; border-radius:50%; background:#fff }
        .launcher-toggle:checked { background:#2eca45 }
        .launcher-toggle:checked::before { transform:translateX(16px) }
        .launcher { position:fixed; right:16px; bottom:16px; display:grid; place-items:center; width:40px; height:40px;
            padding:0; border:1px solid #ffffff80; border-radius:13px; background:#9610d6;
            box-shadow:0 3px 12px #210f3240; cursor:grab; touch-action:none; user-select:none;
            -webkit-touch-callout:none }
        .launcher:hover { background:#810bb9 }
        .launcher:active { cursor:grabbing }
        .launcher svg { width:100%; height:100%; pointer-events:none }
        .quick { position:fixed; background:var(--card); border:1px solid var(--line); border-radius:12px;
            display:flex; align-items:center; padding:2px; gap:2px; box-shadow:0 4px 18px #210f3220 }
        .quick button { border:0; padding:3px 5px }
        .quick .logo { width:23px; height:23px; border-radius:7px; font-size:16px }
        .launcher[hidden], .quick[hidden], .actions[hidden] { display:none }
        .notice { position:fixed; bottom:12px; right:12px; max-width:calc(100vw - 24px); padding:8px 12px;
            background:var(--card); border:1px solid var(--line); border-radius:12px; pointer-events:none }
    `;

    let host, root, dialog, launcher, launcherToggle, quick, toast, toastTimer;
    let launcherPosition = GM_getValue(LAUNCHER_POSITION, null);
    let launcherHidden = GM_getValue(LAUNCHER_HIDDEN, false) === true;
    let launcherDrag;
    let view = 0;
    let countdownTimer;
    let dismissed = false;
    let target = [];
    let suggested;
    let suggestedConfig;
    let usingQuick = false;
    let scanTimer;
    let closeSettings;

    function mount() {
        if (host?.isConnected) return;
        if (host) {
            document.documentElement.append(host);
            return;
        }
        host = node("auth-code-assistant");
        root = host.attachShadow({ mode: "closed" });
        if (typeof CSSStyleSheet.prototype.replaceSync === "function" && "adoptedStyleSheets" in root) {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(styles);
            root.adoptedStyleSheets = [sheet];
        } else {
            root.append(node("style", styles));
        }
        dialog = node("dialog");
        dialog.setAttribute("aria-label", "auth 验证码");
        dialog.addEventListener("close", () => {
            if (!dialog.open) {
                view++;
                closeSettings?.();
                launcherToggle = undefined;
                clearInterval(countdownTimer);
                dialog.replaceChildren();
                updateLauncher();
                scheduleScan();
            }
        });
        quick = node("div", "", "surface quick");
        quick.hidden = true;
        const open = button("", () => openPanel(suggested));
        open.setAttribute("aria-label", "auth 面板");
        open.title = "auth 面板";
        open.append(brand());
        const apply = button("填充", applyQuick, "primary");
        const hide = button("×", () => {
            dismissed = true;
            quick.hidden = true;
        });
        hide.setAttribute("aria-label", "本页关闭浮标");
        quick.append(open, apply, hide);
        launcher = makeLauncher();
        root.append(launcher, quick, dialog);
        document.documentElement.append(host);
        updateLauncher();
    }

    function launcherBounds(x, y) {
        const { clientWidth, clientHeight } = document.documentElement;
        const maxX = Math.max(0, clientWidth - launcher.offsetWidth - 16);
        const maxY = Math.max(0, clientHeight - launcher.offsetHeight - 16);
        return {
            x: Number.isFinite(x) ? Math.min(maxX, Math.max(Math.min(16, maxX), x)) : maxX,
            y: Number.isFinite(y) ? Math.min(maxY, Math.max(Math.min(16, maxY), y)) : maxY,
        };
    }

    function paintLauncher({ x, y }) {
        launcher.style.left = `${x}px`;
        launcher.style.top = `${y}px`;
    }

    function updateLauncher() {
        launcher.hidden = launcherHidden;
        if (launcherToggle) launcherToggle.checked = !launcherHidden;
        if (launcherHidden || launcherDrag || dialog.open) return;
        const preferred = launcherBounds(launcherPosition?.x, launcherPosition?.y);
        const positions = [preferred, launcherBounds(undefined, 0),
            launcherBounds(0, undefined), launcherBounds(0, 0)];
        const { offsetWidth: width, offsetHeight: height } = launcher;
        paintLauncher(positions.find(({ x, y }) => !coversPageControl(x, y, width, height)) || preferred);
    }

    function setLauncherHidden(hidden) {
        if (launcherHidden === hidden) return;
        launcherHidden = hidden;
        GM_setValue(LAUNCHER_HIDDEN, hidden);
        updateLauncher();
    }

    function makeLauncher() {
        const control = node("button", "", "surface launcher");
        control.type = "button";
        control.setAttribute("aria-label", "打开 auth");
        control.title = "打开 auth · 拖动移动 · 右键隐藏";
        control.append(launcherIcon());
        let suppressClick = false;
        control.addEventListener("click", (event) => {
            if (event.isTrusted && (!suppressClick || event.detail === 0)) openPanel();
        });
        control.addEventListener("contextmenu", (event) => {
            if (!event.isTrusted) return;
            event.preventDefault();
            setLauncherHidden(true);
        });
        control.addEventListener("pointerdown", (event) => {
            if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
            const { left, top } = control.getBoundingClientRect();
            suppressClick = false;
            launcherDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
            control.setPointerCapture(event.pointerId);
        });
        control.addEventListener("pointermove", (event) => {
            if (!event.isTrusted || launcherDrag?.id !== event.pointerId) return;
            const dx = event.clientX - launcherDrag.x;
            const dy = event.clientY - launcherDrag.y;
            if (!suppressClick && Math.hypot(dx, dy) < 5) return;
            suppressClick = true;
            launcherDrag.position = launcherBounds(launcherDrag.left + dx, launcherDrag.top + dy);
            paintLauncher(launcherDrag.position);
        });
        control.addEventListener("pointerup", (event) => {
            if (!event.isTrusted || launcherDrag?.id !== event.pointerId) return;
            if (launcherDrag.position) {
                launcherPosition = launcherDrag.position;
                GM_setValue(LAUNCHER_POSITION, launcherPosition);
            }
            launcherDrag = undefined;
            updateLauncher();
            placeQuick();
        });
        control.addEventListener("lostpointercapture", (event) => {
            if (!event.isTrusted || launcherDrag?.id !== event.pointerId) return;
            launcherDrag = undefined;
            updateLauncher();
        });
        return control;
    }

    function showNotice(message, error = false) {
        mount();
        clearTimeout(toastTimer);
        toast?.remove();
        toast = node("div", message, `surface notice${error ? " error" : ""}`);
        toast.setAttribute("role", "status");
        root.append(toast);
        toastTimer = setTimeout(() => toast.remove(), 4200);
    }

    function shell() {
        mount();
        closeSettings?.();
        launcherToggle = undefined;
        const revision = ++view;
        clearInterval(countdownTimer);
        const header = node("header");
        header.append(brand(), node("strong", "auth"), node("span", "", "spacer"));
        const close = button("关闭", () => dialog.close());
        header.append(close);
        const body = node("main", "", "stack");
        dialog.replaceChildren(header, body);
        quick.hidden = true;
        if (!dialog.open) dialog.showModal();
        return { body, current: () => dialog.open && view === revision };
    }

    function statusLine() {
        const label = node("p", "", "status muted");
        label.setAttribute("role", "status");
        return {
            label,
            set(text, error = false) {
                label.textContent = text;
                label.classList.toggle("error", error);
            },
        };
    }

    function labeled(text, input) {
        const label = node("label", text);
        input.setAttribute("aria-label", text);
        label.append(input);
        return label;
    }

    // Runs inside an opaque-origin frame so the host page cannot receive credential
    // keystrokes or read the form. Only the authenticated MessagePort carries values.
    function settingsForm(offer, proof) {
        const address = document.getElementById("address");
        const token = document.getElementById("token");
        const status = document.getElementById("status");
        const reveal = document.getElementById("reveal");
        const test = document.getElementById("test");
        const back = document.getElementById("back");
        const clear = document.getElementById("clear");
        let port;

        window.addEventListener("message", (event) => {
            if (port || event.source !== parent || event.data !== offer || !event.ports[0]) return;
            port = event.ports[0];
            port.onmessage = ({ data }) => {
                if (data.type === "init") {
                    address.value = data.url;
                    token.placeholder = data.url ? "留空保留令牌" : "MCP 令牌";
                    clear.hidden = back.hidden = !data.url;
                    status.textContent = data.url ? "已保存地址，留空保留原令牌" : "请先配置 MCP";
                    address.focus();
                } else {
                    test.disabled = false;
                    status.textContent = data.text;
                    status.classList.toggle("error", data.error);
                }
            };
            port.postMessage(proof);
            new ResizeObserver(() => {
                port.postMessage({ action: "resize", height: document.body.getBoundingClientRect().height });
            }).observe(document.body);
        });

        document.addEventListener("click", (event) => {
            const action = event.target.id;
            if (!event.isTrusted || !port || !event.target.matches("button")) return;
            if (action === "reveal") {
                token.type = token.type === "password" ? "text" : "password";
                reveal.textContent = token.type === "password" ? "显示" : "隐藏";
                reveal.setAttribute("aria-pressed", String(token.type === "text"));
                return;
            }
            if (action === "test") {
                test.disabled = true;
                status.textContent = "连接中…";
                status.classList.remove("error");
            }
            const values = action === "test" || action === "save" ?
                { url: address.value.trim(), token: token.value.trim() } : {};
            port.postMessage({ action, ...values });
        });
        document.addEventListener("keydown", (event) => {
            if (event.isTrusted && event.key === "Escape") port?.postMessage({ action: "close" });
        });
    }

    function resetLookup() {
        metadata.clear();
        cachedConfig = failedLookup = suggestedConfig = suggested = undefined;
        target = [];
        scanRevision++;
        if (quick) quick.hidden = true;
        scheduleScan();
    }

    function openSettings() {
        const previous = config();
        const { body, current } = shell();
        const toggle = node("input", "", "launcher-toggle");
        toggle.type = "checkbox";
        toggle.setAttribute("role", "switch");
        toggle.checked = !launcherHidden;
        toggle.addEventListener("change", () => setLauncherHidden(!toggle.checked));
        launcherToggle = toggle;
        const launcherOption = labeled("悬浮按钮", toggle);
        launcherOption.className = "launcher-option";
        const frame = node("iframe");
        frame.title = "MCP 设置";
        frame.setAttribute("sandbox", "allow-scripts");
        frame.referrerPolicy = "no-referrer";
        frame.style.cssText = "width:100%;height:0;border:0;display:block";
        const fallback = statusLine();
        fallback.set("载入设置…");
        const offer = crypto.randomUUID();
        const proof = crypto.randomUUID();
        const channel = new MessageChannel();
        let ready = false;
        let connectionTest = 0;
        const timer = setTimeout(() => {
            fallback.set("此页面限制设置界面，请在其他 HTTPS 页面打开设置", true);
        }, 3000);
        closeSettings = () => {
            clearTimeout(timer);
            channel.port1.close();
            closeSettings = undefined;
        };

        function respond(text, error = false) {
            if (current()) channel.port1.postMessage({ text, error });
        }

        function read(data) {
            const url = endpoint(data.url);
            const saved = config();
            const token = data.token || (url === saved?.url ? saved.token : "");
            if (!token || /\s/.test(token)) throw new Error("需要有效的 MCP 令牌");
            return { url, token };
        }

        channel.port1.onmessage = async ({ data }) => {
            if (!current()) return;
            if (!ready) {
                if (data !== proof) return;
                ready = true;
                clearTimeout(timer);
                fallback.label.remove();
                channel.port1.postMessage({ type: "init", url: previous?.url || "" });
                return;
            }
            switch (data.action) {
                case "resize":
                    frame.style.height = Math.min(600, Math.ceil(data.height)) + "px";
                    break;
                case "close":
                    dialog.close();
                    break;
                case "back":
                    openPanel();
                    break;
                case "clear":
                    if (!window.confirm("清除 MCP 地址和令牌？")) break;
                    GM_deleteValue(CONFIG);
                    resetLookup();
                    openSettings();
                    break;
                case "clearBindings":
                    if (!window.confirm("清除所有域名绑定？")) break;
                    GM_deleteValue(BINDINGS);
                    resetLookup();
                    connectionTest++;
                    respond("域名绑定已清除");
                    break;
                case "save":
                    try {
                        GM_setValue(CONFIG, read(data));
                        resetLookup();
                        openPanel(undefined, "设置已保存");
                    } catch (error) {
                        connectionTest++;
                        respond(error.message, true);
                    }
                    break;
                case "test": {
                    const revision = ++connectionTest;
                    try {
                        const result = await rpc(read(data), "tools/list");
                        const required = ["list_sources", "list_tags", "list_entries", "get_code"];
                        if (!Array.isArray(result.tools) || !required.every((name) =>
                            result.tools.some((entry) => entry.name === name))) throw new Error("缺少 auth MCP 工具");
                        if (revision === connectionTest) respond("连接成功");
                    } catch (error) {
                        if (revision === connectionTest) respond(error.message, true);
                    }
                    break;
                }
            }
        };
        frame.addEventListener("load", () => {
            frame.contentWindow.postMessage(offer, "*", [channel.port2]);
        }, { once: true });

        const markup = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>${styles}
                :root { color-scheme:light dark }
                body.surface { margin:0; padding:4px; background:var(--paper) }
                h2 { margin:0 }
                #status:not(.error) { color:var(--accent) }
                .manage { border-top:1px solid var(--line); padding-top:12px }
                .manage button { color:var(--danger) }
                [hidden] { display:none }
                .token-field { display:grid; gap:5px }
                .credential { display:flex; gap:8px }
                .credential input { flex:1 }
            </style>
            <body class="surface stack">
                <h2>绑定 MCP</h2>
                <label for="address">MCP 服务地址
                    <input id="address" type="url" placeholder="https://example.com/mcp"
                        autocomplete="off" spellcheck="false">
                    <small>仅本机地址支持 HTTP</small>
                </label>
                <div class="token-field">
                    <label for="token">MCP 令牌</label>
                    <div class="credential">
                        <input id="token" type="password" autocomplete="off" spellcheck="false">
                        <button id="reveal" type="button" aria-pressed="false">显示</button>
                    </div>
                </div>
                <div class="row">
                    <button id="test" type="button">测试</button>
                    <button id="save" class="primary" type="button">保存</button>
                    <button id="back" type="button" hidden>返回</button>
                </div>
                <p id="status" class="status muted" role="status"></p>
                <div class="row manage">
                    <button id="clear" type="button" hidden>清除设置</button>
                    <button id="clearBindings" type="button">清除绑定</button>
                </div>
                <script>(${settingsForm})(${JSON.stringify(offer)}, ${JSON.stringify(proof)})</script>
            </body></html>`;
        frame.src = "data:text/html;charset=utf-8," + encodeURIComponent(markup);
        body.append(frame, fallback.label, launcherOption);
    }

    function openPanel(initialEntry, message = "") {
        const settings = config();
        if (!settings) return openSettings();
        const { body, current } = shell();
        const search = node("input");
        search.type = "search";
        search.maxLength = 200;
        search.placeholder = "搜索发行方或账号";
        search.setAttribute("aria-label", search.placeholder);
        const source = node("select");
        const tag = node("select");
        const filters = node("div", "", "filters");
        filters.append(labeled("数据源", source), labeled("标签", tag));
        const results = node("div", "", "entries");
        const status = statusLine();
        status.set(message);
        const limit = node("p", "", "muted");
        const selection = node("strong");
        const display = node("output", "", "code");
        const timing = node("p", "", "muted");
        const actions = node("div", "", "actions");
        const row = node("div", "", "row");
        const toolbar = node("div", "", "row");
        const heading = node("h2", "验证码");
        heading.style.margin = "0";
        toolbar.append(heading, node("span", "", "spacer"),
            button("刷新", () => {
                metadata.clear();
                failedLookup = undefined;
                status.set("");
                void loadFilters();
                void loadEntries();
            }), button("设置", openSettings));
        let chosen = initialEntry;
        let sources = [];
        let tags = [];
        let listed = [];
        let loading = 0;
        let filterLoading = 0;
        let debounce;
        let copying = false;
        let selectionRevision = 0;

        function options(select, placeholder, items) {
            const previous = select.value;
            select.replaceChildren(new Option(placeholder, ""));
            for (const [value, label] of items) select.add(new Option(label, value));
            if (items.some(([value]) => value === previous)) select.value = previous;
        }

        function updateTags() {
            const names = [...new Set(tags.filter((item) =>
                !source.value || item.sourceId === source.value).map((item) => item.tag))].sort();
            options(tag, "全部标签", names.map((name) => [name, name]));
        }

        async function loadFilters() {
            const revision = ++filterLoading;
            try {
                const [newSources, newTags] = await Promise.all([
                    list(settings, "list_sources"), list(settings, "list_tags"),
                ]);
                if (!current() || revision !== filterLoading) return;
                sources = newSources;
                tags = newTags;
                const previousSource = source.value;
                const previousTag = tag.value;
                options(source, "全部来源", sources.map((item) => [item.sourceId, item.name || item.sourceId]));
                updateTags();
                if (previousSource !== source.value || previousTag !== tag.value) void loadEntries();
                else render();
            } catch (error) {
                if (current() && revision === filterLoading && !status.label.textContent) status.set(error.message, true);
            }
        }

        async function copy(next) {
            if (!chosen || copying) return;
            const entry = chosen;
            const revision = selectionRevision;
            copying = true;
            status.set("取码中…");
            try {
                const { code, deadline } = await readCode(settings, entry, next);
                if (!current() || revision !== selectionRevision) return;
                GM_setClipboard(code, "text");
                status.set(next ? "下一码已复制" : "当前码已复制");
                clearInterval(countdownTimer);
                display.textContent = code;
                const update = () => {
                    if (deadline === null) {
                        timing.textContent = next ? "计数型下一码仅供预览" : "计数型验证码";
                        return false;
                    }
                    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
                    if (!seconds) display.textContent = "";
                    timing.textContent = seconds ? (next ? `下一码约 ${seconds} 秒后生效` : `当前码约 ${seconds} 秒后到期`) :
                        (next ? "下一码已到预计生效时间" : "当前码已到期");
                    return seconds > 0;
                };
                if (update()) countdownTimer = setInterval(() => {
                    if (!update()) clearInterval(countdownTimer);
                }, 250);
            } catch (error) {
                if (current() && revision === selectionRevision) status.set(error.message, true);
            } finally {
                copying = false;
            }
        }

        function bind() {
            if (!chosen) return;
            if (!sameConfig(settings, config())) {
                status.set("MCP 配置已变更，请重新打开面板", true);
                return;
            }
            GM_setValue(BINDINGS, {
                ...bindings(),
                [hostname]: { id: chosen.id, sourceId: chosen.sourceId, issuer: chosen.issuer,
                    account: chosen.account, url: settings.url },
            });
            status.set(`已绑定 ${hostname}`);
        }

        row.append(button("当前码", () => copy(false), "primary"),
            button("下一码", () => copy(true)), button("绑定域名", bind));
        actions.append(selection, row, display, timing);

        function render() {
            results.replaceChildren(...listed.map((entry) => {
                const selected = sameEntry(entry, chosen);
                const item = button("", () => {
                    chosen = entry;
                    selectionRevision++;
                    clearInterval(countdownTimer);
                    display.textContent = timing.textContent = "";
                    status.set("");
                    for (const peer of results.children) {
                        const active = peer === item;
                        peer.classList.toggle("selected", active);
                        peer.setAttribute("aria-pressed", String(active));
                    }
                    showSelection();
                }, selected ? "entry selected" : "entry");
                item.setAttribute("aria-pressed", String(selected));
                const name = sources.find((item) => item.sourceId === entry.sourceId)?.name;
                const badges = node("small", "", "tags");
                for (const tag of entry.tags) {
                    const label = tag.replace(/^#+/, "");
                    if (label) badges.append(node("span", label));
                }
                item.append(node("strong", entryName(entry)), badges,
                    node("small", entry.issuer ? entry.account : ""), node("small", name));
                return item;
            }));
            showSelection();
        }

        function showSelection() {
            actions.hidden = !chosen;
            if (!chosen) {
                selectionRevision++;
                clearInterval(countdownTimer);
                display.textContent = timing.textContent = "";
            }
            if (chosen) selection.textContent = [entryName(chosen),
                chosen.issuer && chosen.account].filter(Boolean).join(" · ");
        }

        async function loadEntries() {
            clearTimeout(debounce);
            if (!current()) return;
            const revision = ++loading;
            const query = search.value.trim();
            const args = { limit: 100 };
            if (query) args.query = query;
            if (source.value) args.sourceId = source.value;
            if (tag.value) args.tag = tag.value;
            limit.textContent = "";
            try {
                const result = await list(settings, "list_entries", args);
                if (!current() || revision !== loading) return;
                listed = result.entries;
                const filtered = Boolean(query || source.value || tag.value);
                if (chosen && (filtered || !result.truncated) &&
                    !listed.some((entry) => sameEntry(entry, chosen))) {
                    chosen = undefined;
                    status.set("");
                }
                limit.textContent = result.truncated ? `显示前 100 项，共 ${result.total} 项，可缩小搜索范围` :
                    (listed.length ? "" : filtered ? "没有匹配的条目" : "暂无可读条目");
                render();
            } catch (error) {
                if (!current() || revision !== loading) return;
                listed = [];
                chosen = undefined;
                render();
                status.set(error.message, true);
            }
        }

        search.addEventListener("input", () => {
            clearTimeout(debounce);
            loading++;
            debounce = setTimeout(() => void loadEntries(), 300);
        });
        source.addEventListener("change", () => {
            updateTags();
            void loadEntries();
        });
        tag.addEventListener("change", () => void loadEntries());
        body.append(toolbar, search, filters, limit, results, actions, status.label);
        options(source, "全部来源", []);
        options(tag, "全部标签", []);
        showSelection();
        search.focus();
        void loadFilters();
        void loadEntries();
    }

    async function applyQuick() {
        if (usingQuick || !suggested || quick.hidden) return;
        const fields = target;
        const entry = suggested;
        const settings = config();
        const page = location.href;
        if (!settings || !sameConfig(settings, suggestedConfig)) {
            scheduleScan();
            return showNotice("MCP 配置已变更，请重试", true);
        }
        usingQuick = true;
        const control = quick.children[1];
        control.disabled = true;
        try {
            const { code } = await readCode(settings, entry);
            if (location.href !== page || dismissed || dialog.open || !sameEntry(entry, suggested) ||
                fields.some((input, index) => target[index] !== input || !visible(input))) {
                throw new Error("验证码输入框已改变，请重试");
            }
            GM_setClipboard(code, "text");
            if (fill(fields, code)) showNotice("验证码已填充并复制");
            else showNotice("验证码已复制，请手动粘贴");
        } catch (error) {
            showNotice(error.message, true);
        } finally {
            usingQuick = false;
            control.disabled = false;
        }
    }

    function overlaps(x, y, width, height, rect) {
        return x < rect.right && x + width > rect.left && y < rect.bottom && y + height > rect.top;
    }

    function coversPageControl(x, y, width, height) {
        const controls = "input, button, select, textarea, label, a[href], [role=button], [contenteditable=true]";
        for (const dx of [1, width / 2, width - 1]) {
            for (const dy of [1, height / 2, height - 1]) {
                if (document.elementsFromPoint(x + dx, y + dy).some((element) => element.closest(controls))) {
                    return true;
                }
            }
        }
        return false;
    }

    function placeQuick() {
        if (!quick || dialog.open || !suggested || !target.length || dismissed) return;
        if (!target.every(visible)) {
            quick.hidden = true;
            return;
        }
        const rects = target.map((input) => input.getBoundingClientRect());
        const left = Math.min(...rects.map((rect) => rect.left));
        const right = Math.max(...rects.map((rect) => rect.right));
        const top = Math.min(...rects.map((rect) => rect.top));
        const bottom = Math.max(...rects.map((rect) => rect.bottom));
        quick.hidden = false;
        const { width, height } = quick.getBoundingClientRect();
        const centered = (top + bottom - height) / 2;
        const aligned = Math.max(6, Math.min(right - width, innerWidth - width - 6));
        const placements = [[right + 8, centered], [left - width - 8, centered],
            [aligned, top - height - 6], [aligned, bottom + 6]];
        const launcherRect = launcher.getBoundingClientRect();
        const position = placements.find(([x, y]) =>
            bottom > 0 && top < innerHeight && right > 0 && left < innerWidth &&
            x >= 4 && y >= 4 && x + width <= innerWidth - 4 && y + height <= innerHeight - 4 &&
            (launcher.hidden || !overlaps(x, y, width, height, launcherRect)) &&
            !coversPageControl(x, y, width, height));
        quick.hidden = !position;
        if (position) {
            quick.style.left = `${position[0]}px`;
            quick.style.top = `${position[1]}px`;
        }
    }

    let scanRevision = 0;
    let failedLookup;
    async function scan() {
        if (dismissed || dialog?.open) return;
        const settings = config();
        const focused = document.activeElement;
        const preferred = settings && focused instanceof HTMLInputElement ? findFields(focused) : [];
        const fields = settings && (preferred.length ? preferred : findFields());
        const revision = ++scanRevision;
        if (!fields?.length) {
            if (quick) quick.hidden = true;
            return;
        }
        if (failedLookup && failedLookup.until > Date.now() && sameConfig(settings, failedLookup.settings)) return;
        try {
            const entry = await matchEntry(settings);
            if (revision !== scanRevision || dialog?.open || dismissed || !sameConfig(settings, config())) return;
            if (!entry) {
                if (quick) quick.hidden = true;
                return;
            }
            mount();
            target = fields;
            suggested = entry;
            suggestedConfig = settings;
            quick.children[1].title = `填充 ${entryName(entry)}`;
            placeQuick();
        } catch {
            if (revision !== scanRevision) return;
            if (quick) quick.hidden = true;
            failedLookup = { settings, until: Date.now() + 30000 };
        }
    }

    function scheduleScan() {
        if (scanTimer) return;
        scanTimer = setTimeout(() => {
            scanTimer = undefined;
            mount();
            updateLauncher();
            void scan();
        }, 100);
    }

    GM_registerMenuCommand("auth · 验证码", () => openPanel());
    GM_registerMenuCommand("auth · 设置", openSettings);
    GM_addValueChangeListener(LAUNCHER_HIDDEN, (_key, _old, updated, remote) => {
        if (!remote) return;
        launcherHidden = updated === true;
        updateLauncher();
        placeQuick();
    });
    GM_addValueChangeListener(LAUNCHER_POSITION, (_key, _old, updated, remote) => {
        if (!remote) return;
        launcherPosition = updated;
        updateLauncher();
    });
    GM_addValueChangeListener(CONFIG, (_key, _old, _updated, remote) => {
        if (!remote) return;
        resetLookup();
        if (dialog?.open) openPanel();
    });
    GM_addValueChangeListener(BINDINGS, (_key, _old, _updated, remote) => {
        if (remote) resetLookup();
    });
    document.addEventListener("focusin", scheduleScan);
    document.addEventListener("visibilitychange", scheduleScan);
    window.addEventListener("scroll", () => {
        placeQuick();
        scheduleScan();
    }, { capture: true, passive: true });
    window.addEventListener("resize", scheduleScan);
    window.addEventListener("focus", scheduleScan);
    new MutationObserver((changes) => {
        if (changes.some((change) => change.target !== host)) scheduleScan();
    }).observe(document.documentElement, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["id", "name", "placeholder", "aria-label", "autocomplete", "inputmode",
            "maxlength", "class", "style", "type", "hidden", "disabled", "readonly", "inert"],
    });
    mount();
    scheduleScan();
})();
