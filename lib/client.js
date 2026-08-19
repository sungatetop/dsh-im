window.__ModuleLoader__.load({
	id: "dsh-im",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_jsx_runtime = require("react/jsx-runtime");
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region lib/web/im-settings.js
		/**
		 * dsh-im settings section, browser half.
		 *
		 * Registers the "IM 渠道" settings section (nav item in the settings
		 * sidebar) and renders a read-only overview of the configured channels
		 * plus a pointer to where the real credentials are configured.
		 */
		const CHANNELS = [
			{ id: "feishu", label: "飞书" },
			{ id: "wecom", label: "企业微信" },
			{ id: "weixin", label: "微信" },
			{ id: "qqbot", label: "QQ" },
			{ id: "dingtalk", label: "钉钉" }
		];
		const STYLESHEET = `
.dsh-im-section { padding: 4px 2px; }
.dsh-im-title { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
.dsh-im-intro { margin: 0 0 16px; font-size: 13px; opacity: 0.75; line-height: 1.6; }
.dsh-im-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.dsh-im-card {
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px; padding: 12px 14px; border-radius: 8px;
  border: 1px solid rgba(127,127,127,0.18);
  background: rgba(127,127,127,0.06);
}
.dsh-im-card-name { font-size: 14px; font-weight: 500; }
.dsh-im-card-desc { font-size: 12px; opacity: 0.6; margin-top: 2px; }
.dsh-im-badge {
  flex: none; font-size: 12px; padding: 2px 10px; border-radius: 999px;
  border: 1px solid rgba(127,127,127,0.25); opacity: 0.7;
}
.dsh-im-hint { margin-top: 16px; font-size: 12px; opacity: 0.6; line-height: 1.6; }
.dsh-im-hint code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
`;
		function ImSettingsSection(props) {
			const { t } = props;
			(0, react.useEffect)(() => {
				const tagId = "dsh-im/settings";
				if (document.querySelector("style[data-plugin-css=\"" + tagId + "\"]") === null) {
					const tag = document.createElement("style");
					tag.dataset.plugin = "dsh-im";
					tag.dataset.pluginCss = tagId;
					tag.textContent = STYLESHEET;
					document.head.appendChild(tag);
				}
			}, []);
			return (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-im-section",
				children: [
					(0, react_jsx_runtime.jsx)("h2", { className: "dsh-im-title", children: t("nav") }),
					(0, react_jsx_runtime.jsx)("p", { className: "dsh-im-intro", children: t("intro") }),
					(0, react_jsx_runtime.jsx)("ul", {
						className: "dsh-im-list",
						children: CHANNELS.map((ch) => (0, react_jsx_runtime.jsxs)("li", {
							className: "dsh-im-card",
							children: [
								(0, react_jsx_runtime.jsxs)("div", {
									children: [
										(0, react_jsx_runtime.jsx)("div", { className: "dsh-im-card-name", children: ch.label }),
										(0, react_jsx_runtime.jsx)("div", { className: "dsh-im-card-desc", children: t("channelDesc", { channel: ch.id }) })
									]
								}),
								(0, react_jsx_runtime.jsx)("span", { className: "dsh-im-badge", children: t("configured") })
							]
						}))
					}),
					(0, react_jsx_runtime.jsx)("p", {
						className: "dsh-im-hint",
						children: (0, react_jsx_runtime.jsx)("span", { children: t("hint") })
					})
				]
			});
		}
		const zh = {
			title: "IM 渠道",
			nav: "IM 渠道",
			intro: "将 dsh agent 接入飞书 / 企业微信 / 微信 / QQ / 钉钉等 IM 平台。这里展示各渠道的状态；真实凭证在 profile 的 cordis.patch.yml 中配置。",
			channelDesc: "渠道标识：{channel}",
			configured: "已接入",
			hint: "启用与凭证在 dsh-im 插件配置（adapters 段）中设置。"
		};
		const en = {
			title: "IM Channels",
			nav: "IM Channels",
			intro: "Expose the dsh agent to Feishu / WeCom / WeChat / QQ / DingTalk. Channel status is shown here; real credentials live in the profile's cordis.patch.yml.",
			channelDesc: "Channel: {channel}",
			configured: "Configured",
			hint: "Enablement and credentials are set in the dsh-im plugin config (adapters)."
		};
		/** Required services (cordis fiber inject). */
		const inject = [
			"slots",
			"locale",
			"connection",
			"remote"
		];
		/** Mount the settings section. */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register("dsh.im", {
				zh,
				en
			}), "dsh-im: settings dictionaries");
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "dsh-im",
				order: 40,
				label: () => ctx.locale.bind("dsh.im")("nav"),
				locale: "dsh.im"
			}, ImSettingsSection));
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
