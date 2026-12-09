// Cursor coordinates: a small readout of the world X/Y (meters) under the
// mouse, plus the helpers the right-click menu's "Copy coordinates" item uses
// (see contextmenu.js). Meters are the save's world units / 100 -- the same
// numbers the tooltip's Position copy button produces (tooltip.js) and the
// in-game coordinate display uses.
//
// The readout is a Leaflet control that map.js adds between the attribution
// line and the zoom buttons, so it stacks just above the attribution in the
// bottom-right corner.

var Coords = {};

(function() {
  "use strict";

  // World meters at a screen point, or null before the map exists.
  Coords.metersAtClient = function(clientX, clientY) {
    if (!MapApp.map) {
      return null;
    }
    var latLng = MapApp.map.mouseEventToLatLng({ clientX: clientX, clientY: clientY });
    var w = EditorTool.mapPxToWorldXY(latLng.lng, latLng.lat);
    return [w[0] / 100, w[1] / 100];
  };

  // "1234, -567" -- whole meters (a map pixel is ~0.9 m, so decimals would
  // be false precision). Same format as the tooltip's Position copy.
  Coords.format = function(m) {
    return Math.round(m[0]) + ", " + Math.round(m[1]);
  };

  // Resolves true/false. Falls back to execCommand when the async clipboard
  // API is missing or refused (insecure context, no permission).
  Coords.copyText = function(text) {
    function fallback() {
      var area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(area);
      return ok;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function() { return true; }, fallback);
    }
    return Promise.resolve(fallback());
  };

  // ---- Readout ---------------------------------------------------------------

  var readout = null;
  var flashTimer = null;
  var lastText = "";

  function setText(text) {
    if (flashTimer) {
      return; // "Copied" is showing; the next move after it clears takes over.
    }
    readout.textContent = text;
  }

  // Briefly swaps the readout for a confirmation after a copy.
  Coords.flash = function(text) {
    if (!readout) {
      return;
    }
    clearTimeout(flashTimer);
    readout.textContent = text;
    readout.classList.add("coordReadoutFlash");
    flashTimer = setTimeout(function() {
      flashTimer = null;
      readout.classList.remove("coordReadoutFlash");
      readout.textContent = lastText;
    }, 1200);
  };

  Coords.attach = function(map) {
    var Control = L.Control.extend({
      options: { position: "bottomright" },
      onAdd: function() {
        readout = L.DomUtil.create("div", "coordReadout");
        readout.title = "Cursor position in world meters (X, Y). Right-click to copy.";
        readout.textContent = "X –  Y –";
        L.DomEvent.disableClickPropagation(readout);
        return readout;
      },
    });
    new Control().addTo(map);

    // Tracks the pointer in screen space rather than map events so it keeps
    // updating over map overlays (canvas, selection rectangle) too.
    map.getContainer().addEventListener("mousemove", function(e) {
      var m = Coords.metersAtClient(e.clientX, e.clientY);
      if (!m) {
        return;
      }
      lastText = "X " + Math.round(m[0]) + "  Y " + Math.round(m[1]) + " m";
      setText(lastText);
    });
  };
})();
