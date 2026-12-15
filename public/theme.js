// Screen colours of the Sales Desk and the CMCG Agent app: "rose" (the original rose
// and light blue, the default) or "cmcg" (the logo's blue, green and orange). The
// choice stays in this browser only. Loaded in <head>, before the page is drawn, so
// it never flashes the other colours. The switch is in the Desk's header (desk-ui.js).
(function () {
  var KEY = "cmcg-theme";
  var root = document.documentElement;
  function read() {
    try { return localStorage.getItem(KEY) === "cmcg" ? "cmcg" : "rose"; } catch (error) { return "rose"; }
  }
  function apply(name) {
    if (name === "cmcg") root.setAttribute("data-theme", "cmcg");
    else root.removeAttribute("data-theme");
  }
  apply(read());
  window.CMCGTheme = {
    get: function () { return root.getAttribute("data-theme") === "cmcg" ? "cmcg" : "rose"; },
    set: function (name) {
      var value = name === "cmcg" ? "cmcg" : "rose";
      apply(value);
      try { localStorage.setItem(KEY, value); } catch (error) { /* private mode: this page only */ }
      return value;
    },
  };
  // Changed in another window of the same app: follow it.
  window.addEventListener("storage", function (event) {
    if (event.key !== KEY) return;
    apply(read());
    try { window.dispatchEvent(new Event("cmcg-theme")); } catch (error) { /* very old browser */ }
  });
})();
