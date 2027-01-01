// Puts the person's theme choice (Light or Dark) on the page before its first paint, so it never
// flashes in the other scheme while the app loads. System needs nothing: S2's page.css follows
// the device. A file, not an inline script, because the Content-Security-Policy allows only
// scripts from Beacon itself. The key and values match src/lib/themePreference.ts. Wrapped in a
// function so it leaves no globals on the page.
(function () {
  try {
    var theme = localStorage.getItem('beacon.theme');
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-color-scheme', theme);
    } else {
      document.documentElement.removeAttribute('data-color-scheme');
    }
  } catch (error) {
    // Storage is turned off: the page follows the device.
  }
})();
