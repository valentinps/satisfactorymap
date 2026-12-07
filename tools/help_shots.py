"""Capture the screenshots used by the in-app "How to use" guide.

    py tools/help_shots.py --serve
    py tools/help_shots.py --serve --only search tooltip

Writes cropped WebP images into map/static/map/help/, where index.html's
guide dialog (help.js) loads them from. Re-run it after a UI change that makes
a screenshot out of date, then rebuild the site.

Drives the real app against dist/ (run tools/build_site.py first) with a real
factory save, because a guide illustrated with an empty map explains nothing.
Defaults to map/uploads/solo_autosave_1.sav; pass --save for another one. The
map positions below (FOCUS etc.) are picked for that save, so with a
different save some crops may land on empty ground.

Requires `pip install playwright pillow` (system Chrome, no browser download).
"""

import argparse
import io
import os
import subprocess
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "map", "static", "map", "help")
DEFAULT_SAVE = os.path.join(REPO, "map", "uploads", "solo_autosave_1.sav")
VIEWPORT = {"width": 1600, "height": 900}
SCALE = 2           # device pixel ratio: crisp on HiDPI screens
MAX_WIDTH = 1400    # output images are downscaled to at most this many pixels wide
QUALITY = 82

# Map-pixel positions in solo_autosave_1.sav: a dense production block, and a
# smaller one for close-ups.
FOCUS = (4950, 4350)
FOCUS_ZOOM = 2


def waitForSave(page):
    page.wait_for_function(
        "window.MapApp && MapApp.layer && MapApp.layer.buckets "
        "&& MapApp.layer.buckets.some(b => b.key.indexOf('building:') === 0) "
        "&& document.getElementById('saveDetailsToggle').style.display !== 'none'",
        timeout=300000)
    page.wait_for_timeout(2500)


def settle(page, ms=700):
    page.wait_for_timeout(ms)


def dismiss(page):
    """Back to a bare map: close dialogs, menus, tool panels and highlights."""
    page.evaluate("""() => {
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      if (window.Panels) Panels.closeTool();
      if (window.Tooltip) Tooltip.unpin();
    }""")
    for _ in range(4):
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)
    page.fill("#mainSearchInput", "")
    page.mouse.move(5, 450)
    settle(page, 400)


def view(page, x, y, zoom):
    page.evaluate("([x, y, z]) => MapApp.map.setView([y, x], z, {animate: false})", [x, y, zoom])
    settle(page, 1200)


def screenOf(page, x, y):
    """Map-pixel point -> page coordinates."""
    p = page.evaluate("""([x, y]) => {
      const pt = MapApp.map.latLngToContainerPoint([y, x]);
      const r = MapApp.map.getContainer().getBoundingClientRect();
      return [pt.x + r.left, pt.y + r.top];
    }""", [x, y])
    return p[0], p[1]


def findBuilding(page, pattern, near):
    """The point of a visible object whose bucket key matches the regex
    `pattern`, closest to `near`."""
    return page.evaluate("""([prefix, nx, ny]) => {
      let best = null, bd = Infinity;
      MapApp.layer.buckets.forEach(b => {
        if (!b.visible || !b.points || !new RegExp(prefix).test(b.key)) return;
        const s = b.pointStride || 2;
        for (let i = 0; i < b.points.length; i += s) {
          const dx = b.points[i] - nx, dy = b.points[i + 1] - ny, d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = [b.points[i], b.points[i + 1]]; }
        }
      });
      return best;
    }""", [pattern, near[0], near[1]])


PRODUCTION = "building:.*/(ConstructorMk1|AssemblerMk1|SmelterMk1|FoundryMk1|ManufacturerMk1)/"
MAP_AREA = {"x": 290, "y": 48, "width": 1240, "height": 852}


def openCategory(page, name):
    for row in page.query_selector_all(".categoryNavRow"):
        if row.inner_text().strip().startswith(name):
            row.click()
            settle(page, 800)
            return
    raise RuntimeError("no category row " + name)


def dockTop(page, panelSelector):
    """The right tool dock down to the end of the open panel's content."""
    dock = box(page, "#toolDock")
    bottom = page.evaluate("""(sel) => {
      let max = 0;
      document.querySelectorAll(sel).forEach(e => {
        const r = e.getBoundingClientRect();
        if (r.height > 0 && r.bottom > max) max = r.bottom;
      });
      return max;
    }""", panelSelector + " .toolPanelBody > *, " + panelSelector + " .toolPanelHeader")
    return {"x": dock["x"], "y": dock["y"], "width": dock["width"], "height": bottom - dock["y"] + 16}


def sidebarTop(page, contentSelector):
    """The left dock from its top down to the end of its content (not the
    empty space below it)."""
    side = box(page, "#sidebar")
    bottom = page.evaluate("""(sel) => {
      let max = 0;
      document.querySelectorAll(sel + ' *').forEach(e => {
        const r = e.getBoundingClientRect();
        if (r.height > 0 && r.bottom > max) max = r.bottom;
      });
      return max;
    }""", contentSelector)
    return {"x": side["x"], "y": side["y"], "width": side["width"], "height": bottom - side["y"] + 14}


def clickSuggestion(page, query, contains):
    page.click("#mainSearchInput")
    page.fill("#mainSearchInput", query)
    settle(page, 900)
    for row in page.query_selector_all(".searchSuggestionRow"):
        if contains.lower() in row.inner_text().lower():
            row.click()
            return True
    raise RuntimeError("no suggestion for " + query)


def setSiteRequests(page, wanted):
    """Fill the site finder's resource rows: [(label, rate), ...]."""
    while page.locator(".siteFinderRequest").count() < len(wanted):
        page.click("#siteFinderAddBtn")
        settle(page, 150)
    rows = page.locator(".siteFinderRequest").all()
    for row, (label, rate) in zip(rows, wanted):
        row.locator("select").select_option(label=label)
        row.locator("input.siteFinderAmount").fill(str(rate))
        row.locator("input.siteFinderAmount").dispatch_event("input")


def categoryStates(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('.categoryNavRow'))
      .map(r => { const c = r.querySelector('input[type=checkbox]'); return c ? c.checked : null; })""")


def restoreCategories(page, states):
    rows = page.query_selector_all(".categoryNavRow")
    for row, want in zip(rows, states):
        box_ = row.query_selector("input[type=checkbox]")
        if box_ is not None and want is not None and box_.is_checked() != want:
            row.query_selector(".toggleSwitch").click()
            settle(page, 200)
    settle(page, 600)


def armShape(page, shape):
    """Arm a measure shape (its button toggles, so only click when needed)."""
    btn = page.locator(".measureShapeBtn[data-shape=%s]" % shape)
    if btn.get_attribute("aria-pressed") != "true":
        btn.click()
        settle(page, 200)


def toggleCategory(page, name):
    for row in page.query_selector_all(".categoryNavRow"):
        if row.inner_text().strip().startswith(name):
            row.query_selector(".toggleSwitch").click()
            settle(page, 600)
            return
    raise RuntimeError("no category row " + name)


def findHittable(page, pattern, near):
    """Like findBuilding, but only a point where a click actually lands on
    that object (and not on a belt drawn over it); returns page coords."""
    p = page.evaluate("""([pattern, nx, ny]) => {
      const re = new RegExp(pattern), cand = [];
      MapApp.layer.buckets.forEach(b => {
        if (!b.visible || !b.points || !re.test(b.key)) return;
        const s = b.pointStride || 2;
        for (let i = 0; i < b.points.length; i += s) {
          const dx = b.points[i] - nx, dy = b.points[i + 1] - ny;
          cand.push([dx * dx + dy * dy, b.points[i], b.points[i + 1]]);
        }
      });
      cand.sort((a, b) => a[0] - b[0]);
      const tol = 8 / Math.pow(2, MapApp.map.getZoom());
      const r = MapApp.map.getContainer().getBoundingClientRect();
      for (const [, x, y] of cand.slice(0, 400)) {
        const hit = MapApp.layer.hitTest(x, y, tol);
        if (hit && re.test(hit.bucket.key)) {
          const pt = MapApp.map.latLngToContainerPoint([y, x]);
          return [pt.x + r.left, pt.y + r.top];
        }
      }
      return null;
    }""", [pattern, near[0], near[1]])
    if not p:
        raise RuntimeError("nothing clickable matches " + pattern)
    return p[0], p[1]


def box(page, selector, pad=0):
    b = page.locator(selector).first.bounding_box()
    if not b:
        raise RuntimeError("not visible: " + selector)
    return {"x": b["x"] - pad, "y": b["y"] - pad,
            "width": b["width"] + 2 * pad, "height": b["height"] + 2 * pad}


def union(*boxes):
    x0 = min(b["x"] for b in boxes)
    y0 = min(b["y"] for b in boxes)
    x1 = max(b["x"] + b["width"] for b in boxes)
    y1 = max(b["y"] + b["height"] for b in boxes)
    return {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}


def clamp(clip):
    x = max(0, clip["x"])
    y = max(0, clip["y"])
    w = min(VIEWPORT["width"], clip["x"] + clip["width"]) - x
    h = min(VIEWPORT["height"], clip["y"] + clip["height"]) - y
    return {"x": x, "y": y, "width": w, "height": h}


class Shooter:
    def __init__(self, page, only):
        self.page = page
        self.only = only
        self.done = []

    def wants(self, name):
        return not self.only or name in self.only

    def save(self, name, clip=None, maxWidth=MAX_WIDTH):
        from PIL import Image
        png = self.page.screenshot(clip=clamp(clip) if clip else None)
        image = Image.open(io.BytesIO(png)).convert("RGB")
        if image.width > maxWidth:
            image = image.resize((maxWidth, round(image.height * maxWidth / image.width)), Image.LANCZOS)
        path = os.path.join(OUT, name + ".webp")
        image.save(path, "WEBP", quality=QUALITY, method=6)
        self.done.append(name)
        print("  %-22s %4dx%-4d %5.0f KB" % (name, image.width, image.height, os.path.getsize(path) / 1024))


def capture(page, save, only):
    s = Shooter(page, only)
    page.goto("http://localhost:%d/index.html" % PORT)
    settle(page, 1800)

    # ---- Getting started -----------------------------------------------------
    if s.wants("load-save"):
        s.save("load-save", box(page, "#sidebarFooter"), maxWidth=700)

    page.set_input_files("#uploadFileInput", save)
    waitForSave(page)

    if s.wants("overview"):
        s.save("overview")

    if s.wants("save-details"):
        page.click("#saveDetailsToggle")
        settle(page, 500)
        s.save("save-details", box(page, "#sidebarFooter"))
        page.click("#saveDetailsToggle")
        settle(page, 300)

    # ---- Exploring -----------------------------------------------------------
    if s.wants("layers"):
        s.save("layers", sidebarTop(page, "#categoryNavColumn"), maxWidth=640)

    if s.wants("layer-detail"):
        openCategory(page, "Production")
        # Unfold the first subcategory, so the per-building rows show too.
        page.locator("#categoryDetailPane .expandToggle >> visible=true").first.click()
        settle(page, 500)
        s.save("layer-detail", sidebarTop(page, "#categoryDetailPane"), maxWidth=640)
        page.click("#detailBackBtn")
        settle(page, 500)

    if s.wants("altitude"):
        view(page, 5000, 4000, -2)
        # Pull the top handle down, so the shot shows a filter in use.
        page.evaluate("""() => {
          const max = document.getElementById('altitudeMaxSlider');
          max.value = String(Number(max.min) + (Number(max.max) - Number(max.min)) * 0.45);
          max.dispatchEvent(new Event('input', {bubbles: true}));
          max.dispatchEvent(new Event('change', {bubbles: true}));
        }""")
        settle(page, 800)
        rail = box(page, "#altitudePanel")
        s.save("altitude", {"x": rail["x"] - 300, "y": 48, "width": rail["width"] + 300,
                            "height": VIEWPORT["height"] - 48}, maxWidth=700)
        page.click("#altitudeResetButton")
        settle(page, 500)

    if s.wants("world"):
        before = categoryStates(page)
        page.click("#uncheckAllButton")
        settle(page, 400)
        toggleCategory(page, "World")
        view(page, 3000, 4600, -2)
        s.save("world", MAP_AREA)
        restoreCategories(page, before)

    view(page, FOCUS[0], FOCUS[1], FOCUS_ZOOM)

    if s.wants("tooltip"):
        x, y = findHittable(page, PRODUCTION, FOCUS)
        page.mouse.move(x - 3, y - 3)
        page.mouse.move(x, y)
        settle(page, 300)
        page.mouse.click(x, y)
        settle(page, 1800)
        tip = box(page, "#tt-tooltip")
        s.save("tooltip", union(tip, {"x": x - 70, "y": y - 70, "width": 140, "height": 140}))
        dismiss(page)

    if s.wants("context-menu"):
        x, y = findHittable(page, PRODUCTION, FOCUS)
        page.mouse.move(x, y)
        settle(page, 200)
        page.mouse.click(x, y, button="right")
        settle(page, 500)
        s.save("context-menu", union(box(page, "#contextMenu"),
                                     {"x": x - 160, "y": y - 110, "width": 320, "height": 220}))
        dismiss(page)

    # ---- Search ----------------------------------------------------------------
    if s.wants("search"):
        page.click("#mainSearchInput")
        page.fill("#mainSearchInput", "iron")
        settle(page, 900)
        s.save("search", union(box(page, "#searchBox", 12), box(page, "#searchSuggestions", 12)), maxWidth=900)
        dismiss(page)

    if s.wants("item-modal") or s.wants("item-highlight"):
        clickSuggestion(page, "computer", "computer")
        settle(page, 2000)
        if s.wants("item-modal"):
            # Unfold the biggest group to show the per-machine rows.
            rows = page.locator("#itemModalList .itemLocationGroupHead, #itemModalList .row").all()
            if rows:
                rows[0].click()
                settle(page, 500)
            s.save("item-modal", box(page, "#itemModal .dlg-inner", 14), maxWidth=900)
        if s.wants("item-highlight"):
            page.click("#itemModalHighlightToggle")
            settle(page, 1000)
            view(page, 4600, 4000, -2)
            s.save("item-highlight", MAP_AREA)
        dismiss(page)
        page.evaluate("() => { const b = document.getElementById('activeFilterClear'); if (b && b.offsetParent) b.click(); }")
        settle(page, 800)

    if s.wants("building-modal"):
        clickSuggestion(page, "assembler", "assembler")
        settle(page, 2000)
        s.save("building-modal", box(page, "#buildingModal .dlg-inner", 14), maxWidth=900)
        dismiss(page)

    if s.wants("depot"):
        page.click("#depotIconButton")
        settle(page, 1800)
        s.save("depot", box(page, "#itemModal .dlg-inner", 14), maxWidth=900)
        dismiss(page)

    # ---- Progression -------------------------------------------------------------
    if s.wants("progression-menu"):
        page.click("#statusMenuButton")
        settle(page, 400)
        s.save("progression-menu", union(box(page, "#statusMenuButton", 10), box(page, "#statusMenu", 10)),
               maxWidth=600)
        page.keyboard.press("Escape")
        settle(page, 200)

    if s.wants("progression"):
        page.click("#statusMenuButton")
        settle(page, 300)
        page.click("#mamIconButton")
        settle(page, 1800)
        s.save("progression", box(page, "#progressionModal .dlg-inner", 14), maxWidth=900)
        dismiss(page)

    # ---- Selection ---------------------------------------------------------------
    # Box the whole production block around FOCUS, starting and ending on
    # empty ground so no hover tooltip gets in the way.
    view(page, FOCUS[0], FOCUS[1], 1)
    bx0, by0, bx1, by1 = page.evaluate("""([fx, fy]) => {
      let a = [1e9, 1e9, -1e9, -1e9];
      MapApp.layer.buckets.forEach(b => {
        if (!b.visible || !b.points || !/^building:.*(Constructor|Assembler|Smelter|Foundry|Manufacturer)/.test(b.key)) return;
        for (let i = 0; i < b.points.length; i += (b.pointStride || 2)) {
          const x = b.points[i], y = b.points[i + 1];
          if (Math.abs(x - fx) > 200 || Math.abs(y - fy) > 200) continue;
          a = [Math.min(a[0], x), Math.min(a[1], y), Math.max(a[2], x), Math.max(a[3], y)];
        }
      });
      return a;
    }""", [FOCUS[0], FOCUS[1]])
    x0, y0 = screenOf(page, bx0 - 14, by0 - 14)
    x1, y1 = screenOf(page, bx1 + 14, by1 + 14)
    x0, x1 = min(x0, x1), max(x0, x1)
    y0, y1 = min(y0, y1), max(y0, y1)
    selectionCrop = {"x": x0 - 260, "y": y0 - 120, "width": x1 - x0 + 520, "height": y1 - y0 + 240}

    def boxSelect():
        page.mouse.move(x0, y0)
        page.evaluate("Tooltip.hide()")
        page.mouse.down(button="right")
        page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, steps=5)
        page.mouse.move(x1, y1, steps=5)
        settle(page, 100)
        page.evaluate("Tooltip.hide()")

    if s.wants("box-select"):
        boxSelect()
        settle(page, 300)
        s.save("box-select", selectionCrop)
    else:
        boxSelect()
    page.mouse.up(button="right")
    page.mouse.move(x1 + 200, y0 - 60)
    page.evaluate("Tooltip.hide()")
    settle(page, 800)

    if s.wants("selection-bar"):
        s.save("selection-bar", union(box(page, "#selectionPanel", 14), selectionCrop))

    if s.wants("selection-list"):
        page.click("#selectionObjectsBtn")
        settle(page, 1500)
        s.save("selection-list", box(page, "#selectionModal .dlg-inner", 14), maxWidth=900)
        page.evaluate("() => document.getElementById('selectionModal').close()")
        settle(page, 300)

    if s.wants("selection-inventory"):
        page.click("#selectionInventoryBtn")
        settle(page, 2500)
        s.save("selection-inventory", box(page, "#selectionModal .dlg-inner", 14), maxWidth=900)
        page.evaluate("() => document.getElementById('selectionModal').close()")
        settle(page, 300)

    # ---- Editing -----------------------------------------------------------------
    if s.wants("move"):
        page.click("#selectionMoveBtn")
        settle(page, 400)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        page.mouse.move(cx + 100, cy + 40, steps=4)
        page.mouse.move(cx + 160, cy + 70, steps=4)
        settle(page, 500)
        s.save("move", MAP_AREA)
        page.keyboard.press("Escape")
        settle(page, 400)

    def reselect():
        if not page.locator("#selectionPanel").is_visible():
            boxSelect()
            page.mouse.up(button="right")
            page.mouse.move(x1 + 200, y0 - 60)
            settle(page, 600)

    if s.wants("offset"):
        reselect()
        page.click("#selectionOffsetBtn")
        settle(page, 500)
        page.fill("#offsetDz", "8")
        s.save("offset", box(page, "#offsetDialog .dlg-inner", 14), maxWidth=600)
        page.click("#offsetCancelBtn")
        settle(page, 300)

    if s.wants("paste"):
        reselect()
        page.click("#selectionCopyBtn")
        settle(page, 2500)
        page.keyboard.press("Control+v")
        settle(page, 1200)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        page.mouse.move(cx + 200, cy - 60, steps=4)
        page.mouse.move(cx + 260, cy - 90, steps=4)
        settle(page, 600)
        s.save("paste", {"x": 290, "y": 48, "width": VIEWPORT["width"] - 290, "height": VIEWPORT["height"] - 48})
        page.click("#pastePanelCancelBtn")
        settle(page, 600)

    # ---- Tools ---------------------------------------------------------------
    dismiss(page)
    page.evaluate("() => { const b = document.getElementById('selectionClearBtn'); if (b && b.offsetParent) b.click(); }")
    settle(page, 400)
    if s.wants("tools"):
        page.click("#toolsButton")
        settle(page, 600)
        s.save("tools", dockTop(page, "#toolsPanel"), maxWidth=700)
        page.click("#toolsButton")
        settle(page, 400)

    if s.wants("copy-paste-panel"):
        page.evaluate("Tools.open('copyPaste')")
        settle(page, 600)
        s.save("copy-paste-panel", dockTop(page, "#copyPastePanel"), maxWidth=700)
        dismiss(page)

    # The drawing tools read best on the bare map: every layer off, then the
    # sidebar put back as it was.
    layersBefore = categoryStates(page)
    if s.wants("measure") or s.wants("network") or s.wants("site-finder"):
        page.click("#uncheckAllButton")
        settle(page, 600)

    if s.wants("measure"):
        view(page, 4200, 3600, -1)
        page.evaluate("Tools.open('measure')")
        settle(page, 500)
        armShape(page, "line")
        pts = [(4000, 3500), (4250, 3380), (4420, 3560)]
        for i, (mx, my) in enumerate(pts):
            px, py = screenOf(page, mx, my)
            page.mouse.move(px, py, steps=3)
            page.mouse.click(px, py)
            settle(page, 600)  # Two quick clicks would read as a double-click (= finish).
        page.keyboard.press("Enter")
        settle(page, 300)
        armShape(page, "circle")
        ax, ay = screenOf(page, 4250, 3800)
        bx, by = screenOf(page, 4350, 3800)
        page.mouse.move(ax, ay)
        page.mouse.down()
        page.mouse.move(bx, by, steps=8)
        page.mouse.up()
        settle(page, 500)
        page.click(".measureShapeBtn[data-shape=circle]")  # disarm
        settle(page, 400)
        s.save("measure", {"x": 290, "y": 48, "width": VIEWPORT["width"] - 290, "height": VIEWPORT["height"] - 48})
        dismiss(page)

    if s.wants("network"):
        view(page, 4200, 3600, -2)
        page.evaluate("Tools.open('network')")
        settle(page, 500)
        page.click("#networkPickBtn")
        for mx, my in [(3500, 3000), (3900, 2700), (4300, 3100), (4700, 2900), (4500, 3700),
                       (3800, 3900), (5000, 3400), (4100, 4300)]:
            px, py = screenOf(page, mx, my)
            page.mouse.click(px, py)
            settle(page, 200)
        page.keyboard.press("Escape")
        page.click("#networkComputeBtn")
        settle(page, 1200)
        s.save("network", {"x": 290, "y": 48, "width": VIEWPORT["width"] - 290, "height": VIEWPORT["height"] - 48})
        page.evaluate("NetworkTool.close()")
        dismiss(page)

    if s.wants("site-finder"):
        page.evaluate("Tools.open('sites')")
        settle(page, 600)
        setSiteRequests(page, [("Iron Ore", 900), ("Coal Ore", 600), ("Limestone Ore", 480)])
        page.click("#siteFinderFindBtn")
        settle(page, 3000)
        s.save("site-finder", {"x": 290, "y": 48, "width": VIEWPORT["width"] - 290, "height": VIEWPORT["height"] - 48})
        dismiss(page)

    restoreCategories(page, layersBefore)

    if s.wants("bottlenecks"):
        page.evaluate("Tools.open('bottlenecks')")
        page.wait_for_function("document.querySelectorAll('#bottleneckFinderList > *').length > 0", timeout=60000)
        settle(page, 800)
        rows = page.locator("#bottleneckFinderList > *").all()
        if rows:
            rows[0].click()
            settle(page, 1500)
            # The finder frames the line tightly; back off so the factory around it shows.
            page.evaluate("MapApp.map.setZoom(MapApp.map.getZoom() - 2, {animate: false})")
            settle(page, 1500)
        s.save("bottlenecks", {"x": 290, "y": 48, "width": VIEWPORT["width"] - 290, "height": VIEWPORT["height"] - 48})
        dismiss(page)

    # ---- An actual edit, last: it changes the save under every later shot. ----
    if s.wants("editor-toolbar"):
        view(page, FOCUS[0], FOCUS[1], 1)
        reselect()
        page.click("#selectionDeleteBtn")
        page.wait_for_function("document.getElementById('editorToolbar').style.display !== 'none'", timeout=120000)
        waitForSave(page)
        tb = box(page, "#editorToolbar", 14)
        s.save("editor-toolbar", union(tb, {"x": tb["x"] - 200, "y": tb["y"] - 160, "width": tb["width"] + 400,
                                            "height": 1}), maxWidth=1000)
        page.click("#saveDetailsToggle")
        settle(page, 500)
        s.save("download-save", box(page, "#sidebarFooter"), maxWidth=640)

    return s.done


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--save", default=DEFAULT_SAVE)
    parser.add_argument("--port", type=int, default=8791)
    parser.add_argument("--serve", action="store_true", help="start tools/serve_site.py for the run")
    parser.add_argument("--headed", action="store_true")
    parser.add_argument("--only", nargs="*", help="capture only these image names")
    args = parser.parse_args()

    global PORT
    PORT = args.port
    os.makedirs(OUT, exist_ok=True)
    server = None
    if args.serve:
        server = subprocess.Popen([sys.executable, os.path.join(REPO, "tools", "serve_site.py"), str(PORT)],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2)
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=not args.headed)
            page = browser.new_page(viewport=VIEWPORT, device_scale_factor=SCALE)
            done = capture(page, args.save, set(args.only) if args.only else None)
            browser.close()
        print("%d images written to %s" % (len(done), OUT))
    finally:
        if server:
            server.terminate()


if __name__ == "__main__":
    main()
