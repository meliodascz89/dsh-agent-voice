window.__ModuleLoader__.load({
  id: "dsh-agent-voice",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");

    const inject = ["slots", "settingsScope"];

    const CSS = ".av-root{display:flex;flex-direction:column;gap:14px;padding:16px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}.av-title{font-size:22px;font-weight:700;margin:0;background:linear-gradient(90deg,#ff7ab6,#7c5cff);-webkit-background-clip:text;background-clip:text;color:transparent}.av-sub{color:#9aa0b4;font-size:12px;margin:0}.av-set{border:1px solid #242838;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:12px}.av-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.av-tag{font-size:11px;color:#ff8fc0;font-weight:700}.av-input{border:1px solid #2a2e3f;background:#151827;color:inherit;border-radius:9px;padding:7px 11px;font:inherit}.av-btn{font:inherit;font-size:12px;font-weight:600;border:1px solid #2a2e3f;background:#1b1f30;color:inherit;border-radius:9px;padding:7px 12px;cursor:pointer}.av-btn:hover{border-color:#ff7ab6}.av-primary{background:linear-gradient(135deg,#ff6aa8,#7c5cff);border:none;color:#fff}.av-switch{position:relative;width:40px;height:22px;background:#2a2e3f;border-radius:22px;cursor:pointer;border:1px solid #3a3f55;transition:.2s}.av-switch.on{background:linear-gradient(135deg,#ff6aa8,#7c5cff)}.av-knob{position:absolute;top:1px;left:1px;width:18px;height:18px;background:#fff;border-radius:50%;transition:.2s}.av-switch.on .av-knob{left:19px}.av-badge{font-size:11px;padding:2px 8px;border-radius:20px;background:#1b1f30;border:1px solid #2a2e3f;color:#9aa0b4}";

    function useAction(scope) {
      return async function call(args) {
        const id = String(Date.now()) + "-" + Math.random().toString(36).slice(2);
        await scope.set("request", JSON.stringify(args));
        await scope.set("requestId", id);
        for (let i = 0; i < 200; i++) {
          const v = scope.getSnapshot().value;
          if (v && v.responseId === id) {
            try { return JSON.parse(v.response); } catch { return { ok: false, error: "bad response" }; }
          }
          await new Promise((r) => setTimeout(r, 400));
        }
        return { ok: false, error: "timeout" };
      };
    }
    function useSnapshot(scope) {
      return React.useSyncExternalStore((cb) => scope.subscribe(cb), () => scope.getSnapshot());
    }

    const FALLBACK_VOICES = [
      { id: "jirka", name: "Jirka (česky, muž)", language: "cs", available: true },
      { id: "kasandra", name: "Kasandra (česky, žena)", language: "cs", available: true },
      { id: "lessac", name: "Lessac (anglicky, žena)", language: "en", available: true },
      { id: "ryan", name: "Ryan (anglicky, muž)", language: "en", available: true },
      { id: "xtts", name: "XTTS v2 (multilingual)", language: "cs,en", available: true },
    ];

    function AgentVoice(props) {
      const [voices, setVoices] = React.useState(FALLBACK_VOICES);
      const [status, setStatus] = React.useState("");
      const [lastPlayed, setLastPlayed] = React.useState(null);

      const action = React.useMemo(() => useAction(props.action), [props.action]);
      const cfgSnap = useSnapshot(props.config);
      const cfg = (cfgSnap && cfgSnap.value) || {};
      const enabled = cfg.enabled !== false;
      const voice = cfg.voice || "jirka";
      const language = cfg.language || "cs";
      const announceTasks = cfg.announceTasks !== false;
      const announceAttention = cfg.announceAttention !== false;
      const volume = cfg.volume ?? 1.0;

      // Live audio playback: watch the status namespace for a new announcement.
      const statusSnap = useSnapshot(props.status);
      const statusJson = (statusSnap && statusSnap.value && statusSnap.value.json) || null;
      React.useEffect(() => {
        if (!statusJson) return;
        let p = null;
        try { p = JSON.parse(statusJson); } catch { return; }
        if (!p || !p.dataUrl || !p.id) return;
        if (p.id === lastPlayed) return;
        setLastPlayed(p.id);
        const audio = new Audio(p.dataUrl);
        audio.volume = Math.max(0, Math.min(1, Number(p.volume ?? 1)));
        audio.play().catch(() => {});
      }, [statusJson, lastPlayed]);

      React.useEffect(() => {
        action({ action: "voices" }).then((r) => {
          if (r && r.ok && r.result && r.result.voices && r.result.voices.length) setVoices(r.result.voices);
        }).catch(() => {});
      }, []);

      function set(field, value) { props.config.set(field, value); }
      async function test() {
        setStatus("Generuji hlas…");
        const r = await action({ action: "test", text: "Ahoj, tady agent. Tohle je můj hlas." });
        setStatus(r && r.ok ? "Přehrávám ukázku 🔊" : ((r && r.error) || "Chyba"));
      }
      async function attention() {
        const r = await action({ action: "attention" });
        setStatus(r && r.ok ? "Přehrávám výzvu k pozornosti 🔔" : ((r && r.error) || "Chyba"));
      }

      return React.createElement("div", { className: "av-root" },
        React.createElement("div", null,
          React.createElement("h1", { className: "av-title" }, "Agent Voice"),
          React.createElement("p", { className: "av-sub" }, "Agent čte nahlas dokončené úkoly a žádosti o pozornost · nikdy nečte úvahy ani průběžné zprávy")),

        React.createElement("div", { className: "av-set" },
          React.createElement("div", { className: "av-row" },
            React.createElement("span", { className: "av-tag" }, "Hlas agenta:"),
            React.createElement("div", { className: "av-switch" + (enabled ? " on" : ""), onClick: () => set("enabled", !enabled) },
              React.createElement("div", { className: "av-knob" })),
            React.createElement("span", { className: "av-sub" }, enabled ? "zapnuto" : "vypnuto")),

          React.createElement("div", { className: "av-row" },
            React.createElement("span", { className: "av-tag" }, "Hlas:"),
            React.createElement("select", { className: "av-input", value: voice, onChange: (e) => set("voice", e.target.value) },
              voices.map((v) => React.createElement("option", { key: v.id, value: v.id, disabled: v.available === false },
                v.name + (v.available === false ? " (nedostupný)" : ""))))),

          React.createElement("div", { className: "av-row" },
            React.createElement("span", { className: "av-tag" }, "Jazyk:"),
            React.createElement("select", { className: "av-input", value: language, onChange: (e) => set("language", e.target.value) },
              React.createElement("option", { value: "cs" }, "čeština"),
              React.createElement("option", { value: "en" }, "english"))),

          React.createElement("div", { className: "av-row" },
            React.createElement("span", { className: "av-tag" }, "Hlasitost:"),
            React.createElement("input", { type: "range", min: 0, max: 1, step: 0.1, value: volume, onChange: (e) => set("volume", Number(e.target.value)) }),
            React.createElement("span", { className: "av-badge" }, Math.round(volume * 100) + " %")),

          React.createElement("div", { className: "av-row" },
            React.createElement("label", { className: "av-sub" },
              React.createElement("input", { type: "checkbox", checked: announceTasks, onChange: (e) => set("announceTasks", e.target.checked) }),
              " oznamovat dokončené úkoly"),
            React.createElement("label", { className: "av-sub" },
              React.createElement("input", { type: "checkbox", checked: announceAttention, onChange: (e) => set("announceAttention", e.target.checked) }),
              " oznamovat žádost o pozornost")),

          React.createElement("div", { className: "av-row" },
            React.createElement("button", { className: "av-btn av-primary", onClick: test }, "▶ Vyzkoušet hlas"),
            React.createElement("button", { className: "av-btn", onClick: attention }, "🔔 Výzva k pozornosti"),
            status ? React.createElement("span", { className: "av-badge" }, status) : null)),

        React.createElement("p", { className: "av-sub" },
          "Doporučené použití: agent zavolá dsh_agent_voice action='speak' po dokončení úkolu a action='attention', " +
          "když tě potřebuje u počítače. Úvahy ani průběžné zprávy se nikdy nečtou nahlas."));
    }

    function apply(ctx) {
      const style = document.createElement("style");
      style.textContent = CSS;
      document.head.appendChild(style);
      ctx.effect(() => () => style.remove());

      const action = ctx.settingsScope.bind({ namespace: "agent-voice-action" });
      const config = ctx.settingsScope.bind({ namespace: "agent-voice" });
      const status = ctx.settingsScope.bind({ namespace: "agent-voice-status" });
      ctx.slots.inject("conversation.view", () => ctx.slots.register({
        name: "conversation.view",
        id: "studio-agent-voice",
        order: 10,
        label: () => "🔊 Agent Voice",
        inject: () => ({ action, config, status }),
        children: {},
      }, AgentVoice));
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
