(function () {
  var btn = document.getElementById("retry-btn");
  var statusEl = document.getElementById("status-msg");
  var busy = false;

  if (!btn || !statusEl) return;

  function attemptLoad() {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    btn.textContent = "Connecting…";
    statusEl.textContent = navigator.onLine
      ? "Attempting to reconnect…"
      : "Still offline — waiting for network…";

    if (window.electronBridge && typeof window.electronBridge.retryLoad === "function") {
      window.electronBridge.retryLoad().catch(function () {
        busy = false;
        btn.disabled = false;
        btn.textContent = "Retry";
        statusEl.textContent = "Connection failed. Try again when online.";
      });
    } else {
      window.location.reload();
    }

    setTimeout(function () {
      busy = false;
      btn.disabled = false;
      btn.textContent = "Retry";
    }, 4000);
  }

  btn.addEventListener("click", attemptLoad);
  window.addEventListener("online", function () {
    statusEl.textContent = "Back online — reconnecting…";
    attemptLoad();
  });
})();
