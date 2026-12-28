(() => {
  if (location.origin !== "https://meet.yaposo.su" || window === window.top) return;

  // The External API serializes configOverwrite in the Jitsi iframe's fragment.
  const parameters = location.hash.slice(1).split("&").filter(Boolean).flatMap(parameter => {
    const equals = parameter.indexOf("=");
    const name = parameter.slice(0, equals);
    if (name === "config.toolbarConfig.alwaysVisible") return [];
    if (name !== "config.customToolbarButtons") return [parameter];
    try {
      const buttons = JSON.parse(decodeURIComponent(parameter.slice(equals + 1)));
      if (!Array.isArray(buttons)) return [parameter];
      const retained = buttons.filter(button => button?.id !== "watch-together");
      return retained.length
        ? [`${name}=${encodeURIComponent(JSON.stringify(retained))}`]
        : [];
    } catch {
      return [parameter];
    }
  });
  parameters.push("config.toolbarConfig.alwaysVisible=true");
  const target = new URL(location.href);
  target.hash = parameters.join("&");
  history.replaceState(history.state, "", target);
})();
