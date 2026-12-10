// Help -- the "How to use" guide: one dialog explaining every feature, sorted
// into categories by what the user is trying to do.
//
// Opened from the app bar's "How to use" button, the search bar ("how to
// use", "help", "guide"), the ? or F1 key, or a #help / #help/<topic> link.
// The dialog has a category/topic index on the left, the topics on the right
// (the index follows the scroll), and a filter field that narrows both to the
// topics mentioning what was typed.
//
// The content lives in CATEGORIES below as data, so adding or fixing a topic
// never touches the rendering. Screenshots are in help/ and are captured by
// tools/help_shots.py -- re-run it when a UI change makes one out of date.
// Their pixel sizes are listed in IMAGES so the layout does not jump while
// they load (they are lazy: most people read two topics, not thirty).

var Help = {};

(function() {
  "use strict";

  var el = UI.el;

  // name -> [width, height] of help/<name>.webp (tools/help_shots.py output).
  var IMAGES = {
    "altitude": [700, 1638], "bottlenecks": [1400, 911], "box-select": [1400, 727],
    "building-modal": [900, 1228], "context-menu": [728, 814], "copy-paste-panel": [700, 700],
    "depot": [900, 1081], "download-save": [560, 342], "editor-toolbar": [1000, 193],
    "item-highlight": [1400, 962], "item-modal": [900, 1081], "layer-detail": [562, 1100],
    "layers": [562, 1340], "load-save": [560, 244], "measure": [1400, 911], "move": [1400, 962],
    "network": [1400, 911], "offset": [600, 501], "overview": [1400, 788], "paste": [1400, 911],
    "progression-menu": [488, 520], "progression": [900, 1228], "save-details": [560, 342],
    "search": [900, 579], "selection-bar": [1400, 1119], "selection-inventory": [900, 430],
    "selection-list": [900, 915], "site-finder": [1400, 911], "tools": [700, 836],
    "tooltip": [740, 1208], "world": [1400, 962],
  };

  // Category icons: stroke paths on a 24px grid, drawn with UI.svg.
  var ICON = {
    start: ["M5 12h14", "M13 6l6 6-6 6"],
    explore: ["M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z", "M9 4v14", "M15 6v14"],
    search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z", "M16.5 16.5 21 21"],
    select: ["M4 8V5a1 1 0 0 1 1-1h3", "M16 4h3a1 1 0 0 1 1 1v3", "M20 16v3a1 1 0 0 1-1 1h-3", "M8 20H5a1 1 0 0 1-1-1v-3"],
    edit: ["M4 20h4L19 9l-4-4L4 16v4Z", "M13.5 6.5l4 4"],
    tools: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],
    progress: ["M4 20V10", "M12 20V4", "M20 20v-7"],
    keys: ["M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z", "M7 10h.01M11 10h.01M15 10h.01M7 14h10"],
  };

  // ---- Content ----------------------------------------------------------------
  //
  // A topic: { id, title, lead, figures, side, steps, tips, keywords, html }
  //   lead     one sentence: what the feature is for
  //   figures  [{ img, caption }] -- `side: true` puts a single tall figure
  //            beside the text instead of under it
  //   steps    the "How to use it" list (inline HTML allowed)
  //   tips     the "Good to know" list
  //   keywords extra words the filter field should match
  //   html     free-form body, for topics that are not a list of steps
  var CATEGORIES = [
    {
      id: "start",
      title: "Getting started",
      intro: "Open a save, find your way around the screen, and learn what stays on your computer.",
      topics: [
        {
          id: "interface",
          title: "The screen at a glance",
          lead: "Everything is one screen: the map in the middle, with panels docked around it.",
          callouts: true,
          keywords: "layout interface overview tour screen panels bar",
        },
        {
          id: "load",
          title: "Open a save file",
          lead: "Drop a <b>.sav</b> file anywhere on the window and your whole factory appears in a few seconds.",
          figures: [{ img: "load-save", caption: "The Save File panel, at the bottom of the left panel." }],
          side: true,
          steps: [
            "Drag a <b>.sav</b> file from your file explorer and drop it anywhere on the page, or click <b>Drop a .sav here or click to browse</b> and pick the file.",
            "Wait for the progress bar to finish. A typical save takes a few seconds, and the biggest ones about ten.",
            "To open a different save, just drop the next one: it replaces the current one.",
          ],
          tips: [
            "On Windows, your saves are in <code>%LOCALAPPDATA%\\FactoryGame\\Saved\\SaveGames\\</code>, in a folder named with a long number. Paste that path into the file picker's address bar.",
            "<b>Your save never leaves your computer.</b> It is read inside your browser: nothing is uploaded, and the page keeps working offline once it has loaded.",
            "You can also open a save from a link: add <code>?url=</code> and the address of a <b>.sav</b> to the page address. The server hosting the file must allow cross-origin downloads (CORS).",
          ],
          keywords: "upload open drop file sav load browse savegames folder location url link offline privacy",
        },
        {
          id: "navigate",
          title: "Move around the map",
          lead: "The map moves like any online map, and some of it works before you load anything.",
          steps: [
            "<b>Drag</b> with the left mouse button to pan.",
            "Use the <b>mouse wheel</b> to zoom in and out, or the <b>+</b> and <b>&minus;</b> buttons in the bottom-right corner.",
            "Click the <b>&#9776;</b> button at the far left of the top bar to hide the left panel and give the map more room. Drag the panel's right edge to resize it.",
          ],
          tips: [
            "Before you load a save, the map already shows the game's resource nodes, collectables (slugs, Somersloops, hard drives...) and the World layer. The Measure, Network and Resource site finder tools work too.",
          ],
          keywords: "pan zoom drag wheel scroll move hide panel sidebar resize width no save",
        },
        {
          id: "save-details",
          title: "Save details, unload and download",
          lead: "The bottom of the left panel shows what is loaded, and holds the save's settings and actions.",
          figures: [{ img: "save-details", caption: "Click the object count to show the save's game settings." }],
          side: true,
          steps: [
            "The <b>object count</b> (for example <em>147,027 objects</em>) is shown under the Save File panel. Click it to see the save's game settings.",
            "<b>Download save</b> appears here once you have edited the save. See <a data-help-link=\"edit-basics\">How editing works</a>.",
            "<b>Unload</b> (next to the panel's title) closes the save and frees its memory.",
          ],
          keywords: "object count settings session unload eject close memory download export",
        },
        {
          id: "desktop",
          title: "Very large saves and the desktop app",
          lead: "The free Windows desktop app opens saves of any size, and can pull a save straight from a dedicated server.",
          steps: [
            "Get the installer from the <b>Desktop app</b> link in the Save File panel (it opens the project's Releases page).",
            "Open saves the same way as in the browser. The screen and the features are identical.",
            "To get the newest save from a <b>dedicated server</b>, open <b>From dedicated server</b> in the Save File panel, enter the server's address and admin password, and click <b>Fetch latest save</b>.",
          ],
          tips: [
            "Browsers limit a page to 4&nbsp;GB of memory, which the very biggest factories can exceed. The desktop app has no such limit, and can also copy more objects at once.",
            "The server must have <b>TCP</b> port 7777 open (or its custom port), not only UDP, because that is where its management API listens.",
            "Windows may warn that the installer comes from an unknown publisher, because it is not code-signed. Choose <em>More info &rarr; Run anyway</em>.",
          ],
          keywords: "desktop app tauri windows install memory limit 4gb big large dedicated server fetch password port 7777",
        },
      ],
    },
    {
      id: "explore",
      title: "Exploring the map",
      intro: "Choose what is drawn, look at any object up close, and see the world the in-game map does not show.",
      topics: [
        {
          id: "layers",
          title: "Show and hide layers",
          lead: "The left panel lists everything on the map, grouped like the game's build menu, with a switch for each group.",
          figures: [
            { img: "layers", caption: "Categories. The switch shows or hides the whole category." },
            { img: "layer-detail", caption: "Inside a category: one row per building type." },
          ],
          pair: true,
          steps: [
            "Flip a category's <b>switch</b> to show or hide it on the map. The number next to it is how many objects it holds.",
            "Click a <b>category name</b> (or its <b>&rsaquo;</b>) to open it and switch its subcategories and building types one by one. Click <b>&#9656;</b> on a subcategory to unfold it.",
            "Click <b>&lsaquo;</b> at the top, or press <kbd>Esc</kbd>, to go back to the list of categories.",
            "<b>Check all</b> and <b>Uncheck all</b> at the top show or hide everything at once.",
            "Under <b>Buildings</b> at the bottom, choose how buildings and vehicles are drawn: <b>Simple</b> boxes, <b>Sprites</b> (top-down images of the real models), or <b>Auto</b>, which switches to sprites as you zoom in. Your choice is remembered.",
          ],
          tips: [
            "Resource nodes, wells, collectables, creature spawners, dropped items and the World layer start hidden, so the factory reads clearly. Switch them on when you need them.",
            "Collectables are split into <em>Remaining</em> and <em>Collected</em>, so you can see which slugs, Somersloops, Mercer Spheres and hard drives you have not picked up yet.",
          ],
          keywords: "sidebar categories filter visibility toggle switch check all uncheck render mode simple sprites auto resource nodes collectables slugs somersloop hard drive spawners vehicles foundation",
        },
        {
          id: "inspect",
          title: "Inspect any object",
          lead: "Point at any object to see what it is, and click it to keep its details open.",
          figures: [{ img: "tooltip", caption: "A pinned Smelter: recipe, clock speed, power, inventories and power shards." }],
          side: true,
          steps: [
            "<b>Point</b> at a building, belt, pipe, node or vehicle: a tooltip follows the cursor.",
            "<b>Click</b> the object to pin the tooltip. It stays open and you can click inside it.",
            "In a pinned tooltip, click <b>All properties</b> to see every raw value the save stores, or the copy icon next to <b>Coordinates</b> to copy them.",
            "Click anywhere else on the map, or the <b>&times;</b> in its corner, to close it.",
          ],
          tips: [
            "Machines show their recipe, clock speed, progress, power use, input and output inventories, and power shards or Somersloops.",
            "Belts show the items riding on them right now. If a belt line mixes speeds, the tooltip warns that a slower segment is holding it back, and <b>Show on map</b> highlights the whole line with its slow parts in red.",
          ],
          keywords: "tooltip hover click pin details recipe clock speed overclock power inventory properties coordinates copy belt items transit bottleneck",
        },
        {
          id: "altitude",
          title: "Filter by altitude",
          lead: "Show only what sits between two heights, to look at one floor of a tall factory at a time.",
          figures: [{ img: "altitude", caption: "The altitude rail on the right edge of the screen." }],
          side: true,
          steps: [
            "Drag the <b>top handle</b> of the rail on the right edge down to hide everything above that height.",
            "Drag the <b>bottom handle</b> up to hide everything below.",
            "The labels show the current limits in metres. Click the <b>reset</b> button under the rail to show every height again.",
          ],
          tips: [
            "Selections only pick up what the altitude filter leaves visible, which makes it easy to select a single floor.",
          ],
          keywords: "height floor level elevation z vertical slider range rail",
        },
        {
          id: "world",
          title: "Caves, world border and water",
          lead: "The World layer draws things the in-game map does not show, traced from the game's own level data.",
          figures: [{ img: "world", caption: "World layer: caves (purple), the world border (red) and pumpable water (cyan)." }],
          steps: [
            "Switch on <b>World</b> in the left panel. Open it to choose its parts one by one.",
            "<b>Caves</b> are outlined with their name, and their area and depth on hover.",
            "The <b>world border</b> marks where the damaging zone starts, and the altitudes it starts at.",
            "<b>Pumpable water</b> shows every lake, river and stretch of ocean where a Water Extractor can actually be placed, which is well inside the ocean the game draws.",
          ],
          keywords: "world caves cave border boundary edge death zone water extractor ocean lake river swim",
        },
        {
          id: "hide",
          title: "Hide single objects (right-click menu)",
          lead: "Right-click an object to hide just that one, its whole type, or its category.",
          figures: [{ img: "context-menu", caption: "The right-click menu on a Smelter." }],
          side: true,
          steps: [
            "<b>Right-click</b> an object on the map (click without dragging).",
            "Choose <b>Hide this object</b>, <b>Hide layer</b> (every building of that type) or <b>Hide category</b>.",
            "Hidden single objects are listed by a <b>Restore hidden objects</b> button at the top of the left panel. Click it to bring them all back.",
          ],
          tips: [
            "The same menu has <b>Move</b>, <b>Copy</b>, <b>Delete</b> and <b>Paste here</b>. See <a data-help-link=\"edit-basics\">Editing your save</a>.",
            "<b>Copy coordinates</b>, at the top of every right-click menu, copies the X, Y of the clicked spot in meters. The cursor's position is always shown in the bottom-right corner, above the license line.",
            "Right-clicking empty ground opens a menu with only <b>Copy coordinates</b> and <b>Paste here</b>.",
          ],
          keywords: "right click context menu hide object layer category restore hidden coordinates cursor position copy xy meters",
        },
      ],
    },
    {
      id: "search",
      title: "Search and inventories",
      intro: "Find any item, building or tool, and see exactly where your stock is.",
      topics: [
        {
          id: "search-bar",
          title: "The search bar",
          lead: "One search box for items, buildings, vehicles, resources, creatures, map layers and tools.",
          figures: [{ img: "search", caption: "Typing “iron”: matches are grouped by kind." }],
          steps: [
            "Click the search box at the top, or press <kbd>Ctrl</kbd>+<kbd>F</kbd>, and start typing.",
            "Use <kbd>&uarr;</kbd> <kbd>&darr;</kbd> to move through the results and <kbd>Enter</kbd> to open one, or click it.",
            "Rows with an <b>eye</b> button can be shown or hidden on the map right from the results.",
          ],
          tips: [
            "An <b>item</b> opens the list of everywhere it is stored. A <b>building</b> or <b>vehicle</b> opens its summary. A <b>tool</b> opens that tool.",
          ],
          keywords: "search find lookup ctrl f type query results items buildings vehicles creatures tools",
        },
        {
          id: "find-item",
          title: "Find where an item is",
          lead: "Look up an item to see every container, machine, belt and ground pile holding it, with totals.",
          figures: [
            { img: "item-modal", caption: "Every place holding Computers, grouped by building type." },
            { img: "item-highlight", caption: "Show only these on map: every location gets a pin." },
          ],
          pair: true,
          steps: [
            "Search for the item and select it. The list shows the total, then one row per building type; click a row's <b>&rsaquo;</b> to list each building with its position and amount.",
            "Point at a row to see that building's tooltip. Click its <b>target</b> button to drop a marker on it and fly the map there.",
            "Click <b>Show only these on map</b> to hide everything else and pin every location. A bar at the top of the map shows the active filter.",
            "In that bar, <b>Details</b> reopens the list and <b>Clear filter</b> brings back every layer you had on.",
          ],
          tips: [
            "Items riding on belts, items dropped on the ground and the Dimensional Depot are counted too, not only containers and machines.",
          ],
          keywords: "item location where stored storage container inventory find stock count total highlight pin show only filter banner clear",
        },
        {
          id: "building-info",
          title: "Building summary",
          lead: "Search for a building type to see how many you have, their power draw, what they make and what they hold.",
          figures: [{ img: "building-modal", caption: "The Assembler summary." }],
          side: true,
          steps: [
            "Search for a building (for example <em>Assembler</em>) and select it.",
            "Read the totals at the top: <b>count</b>, <b>power draw</b> and <b>recipes in use</b>. Below, the recipe mix shows how many machines run each recipe, then their combined inventory.",
            "Click <b>Show only this on map</b> to see just those buildings. The <b>eye</b> in the corner shows or hides them without hiding anything else.",
          ],
          tips: [
            "Vehicles work the same way: search for a vehicle or a train to see the fleet, its fuel and its cargo.",
          ],
          keywords: "building summary count power draw recipes machines combined inventory vehicle fleet train truck drone",
        },
        {
          id: "depot",
          title: "Dimensional Depot",
          lead: "See everything uploaded to your Dimensional Depot, in one list.",
          figures: [{ img: "depot", caption: "Dimensional Depot contents." }],
          side: true,
          steps: [
            "Click <b>Depot</b> in the top bar.",
            "The list shows each item and its amount. Point at a row for details.",
          ],
          keywords: "dimensional depot central storage uploaded cloud items",
        },
      ],
    },
    {
      id: "select",
      title: "Selecting",
      intro: "Draw a box around part of your factory to count it, total its inventory, or edit it.",
      topics: [
        {
          id: "box-select",
          title: "Select part of the factory",
          lead: "Hold the right mouse button and drag a box: everything visible inside it is selected.",
          figures: [
            { img: "box-select", caption: "Right-drag to draw the selection box." },
            { img: "selection-bar", caption: "Selected objects turn blue, and the selection bar appears." },
          ],
          pair: true,
          steps: [
            "<b>Right-click and drag</b> on the map to draw a box. Let go to select what is inside.",
            "Hold <kbd>Ctrl</kbd> while dragging to <b>add</b> a box to the current selection.",
            "<kbd>Ctrl</kbd>+<b>click</b> an object to add it to the selection or take it out.",
            "<kbd>Ctrl</kbd>+<kbd>A</kbd> selects every visible object.",
            "Click the <b>&times;</b> at the end of the selection bar to clear the selection.",
          ],
          tips: [
            "Only what is <b>visible</b> gets selected: hide layers or use the altitude filter first to select exactly what you want (for example only machines, or one floor).",
          ],
          keywords: "select selection box rectangle right drag ctrl click add remove select all ctrl a clear",
        },
        {
          id: "selection-list",
          title: "List and measure what you selected",
          lead: "<b>List objects</b> counts the selection by type, with the total length of belts, pipes, rails and lifts.",
          figures: [{ img: "selection-list", caption: "List objects: counts per type, and lengths for lines." }],
          side: true,
          steps: [
            "Select part of the factory.",
            "Click <b>List objects</b> in the selection bar.",
            "Each row shows how many of that type you selected. Belts, lifts, pipes, rails and power lines also show their total length in metres.",
          ],
          keywords: "list objects count types length belt pipe rail lift metres meters bill of materials",
        },
        {
          id: "selection-inventory",
          title: "Total inventory of a selection",
          lead: "<b>Total inventory</b> adds up the contents of every selected building.",
          figures: [{ img: "selection-inventory", caption: "The combined contents of a selected smelting block." }],
          steps: [
            "Select part of the factory, for example a row of storage containers.",
            "Click <b>Total inventory</b> in the selection bar to see every item and its total.",
          ],
          keywords: "total inventory sum contents storage containers items selection",
        },
      ],
    },
    {
      id: "edit",
      title: "Editing your save",
      intro: "Move, copy, paste and delete parts of your factory, then download the edited save and play it.",
      topics: [
        {
          id: "edit-basics",
          title: "How editing works",
          lead: "Edits are made to a copy in your browser. Your original file is never touched until you download and replace it yourself.",
          figures: [
            { img: "editor-toolbar", caption: "The edit bar, at the top of the map: edit count, Undo and Redo." },
            { img: "download-save", caption: "Download save, in the save details." },
          ],
          pair: true,
          steps: [
            "Make your edits: <a data-help-link=\"move\">move</a>, <a data-help-link=\"copy-paste\">copy and paste</a> or <a data-help-link=\"delete\">delete</a>.",
            "Every edit is counted in the <b>edit bar</b> at the top of the map. <b>Undo</b> (<kbd>Ctrl</kbd>+<kbd>Z</kbd>) and <b>Redo</b> (<kbd>Ctrl</kbd>+<kbd>Y</kbd>) step through them.",
            "When you are done, open the save details (click the object count at the bottom of the left panel) and click <b>Download save</b>.",
            "Put the downloaded file in your save folder and load it in the game.",
          ],
          tips: [
            "<b>Keep a backup</b> of the original save before replacing it.",
            "Buildings, foundations, walls, belts, pipes, rails, hypertubes and power lines can be edited. Vehicles, resource nodes and collectables can be selected but not edited.",
            "A power line moves or copies only together with both of the things it connects.",
            "Edits are lost if you close the tab or load another save without downloading.",
          ],
          keywords: "edit editing undo redo download export save backup game load edit count",
        },
        {
          id: "move",
          title: "Move objects",
          lead: "Pick up a selection and place it somewhere else, turning it in steps of 90°.",
          figures: [{ img: "move", caption: "Moving: the amber ghost shows where the selection will land." }],
          steps: [
            "Select what you want to move and click <b>Move</b> in the selection bar. For a single object, right-click it and choose <b>Move this object</b>.",
            "Move the mouse: an amber outline shows where it will go.",
            "Press <kbd>R</kbd> to rotate it 90°.",
            "<b>Click</b> to place it, or press <kbd>Esc</kbd> to cancel.",
          ],
          keywords: "move relocate place drag ghost rotate r",
        },
        {
          id: "offset",
          title: "Move by an exact distance (and change height)",
          lead: "Shift a selection by an exact number of metres. It is the only way to move things up or down.",
          figures: [{ img: "offset", caption: "Move by offset: raise the selection by 8 m (one foundation)." }],
          side: true,
          steps: [
            "Select what you want to move and click <b>Offset&hellip;</b> in the selection bar.",
            "Enter the distances in metres: <b>East / West</b>, <b>South / North</b> and <b>Up / Down</b>. Negative numbers go the other way.",
            "Optionally choose a <b>rotation</b>, then click <b>Apply</b>.",
          ],
          tips: [
            "A foundation is 8&nbsp;m wide and a wall is 4&nbsp;m high, so moving by multiples of those keeps things on the grid.",
          ],
          keywords: "offset exact distance metres up down altitude height raise lower rotate precise",
        },
        {
          id: "copy-paste",
          title: "Copy and paste",
          lead: "Duplicate part of your factory, in the same save or in another one.",
          figures: [
            { img: "paste", caption: "Pasting: the ghost shows the copy's position, and the Paste panel on the right sets it exactly." },
            { img: "copy-paste-panel", caption: "Tools → Copy & paste walks you through it." },
          ],
          pair: true,
          steps: [
            "Select what you want to copy and click <b>Copy</b> in the selection bar (or press <kbd>Ctrl</kbd>+<kbd>C</kbd>).",
            "Press <kbd>Ctrl</kbd>+<kbd>V</kbd> (or <b>Paste&hellip;</b> in the Copy & paste tool). A ghost of the copy follows the mouse, and the <b>Paste</b> panel opens on the right.",
            "Click the map to choose where the copy's centre goes, or type the <b>X</b>, <b>Y</b> and <b>Altitude</b>. <b>Original location</b> pastes it exactly where it was copied from.",
            "Fine-tune with the offsets, press <kbd>R</kbd> or use <b>Rotate</b> to turn it, then press <kbd>Enter</kbd> or click <b>Paste</b>.",
            "Quicker: right-click the map and choose <b>Paste here</b> to drop the copy at that spot.",
          ],
          tips: [
            "<b>Copy between saves:</b> copy, load the other save in the same tab, and paste.",
            "Copies of up to 50,000 objects also go through your system clipboard, so you can paste them into another browser tab. In the browser a single copy is limited to 150,000 objects; the desktop app has no limit.",
          ],
          keywords: "copy paste duplicate clone ctrl c ctrl v paste here another save between saves tab clipboard blueprint",
        },
        {
          id: "delete",
          title: "Delete objects",
          lead: "Remove a selection, or a single object, from the save.",
          steps: [
            "Select what you want to remove and click <b>Delete</b> in the selection bar. For a single object, right-click it and choose <b>Delete this object</b>.",
            "Changed your mind? Press <kbd>Ctrl</kbd>+<kbd>Z</kbd>.",
          ],
          tips: [
            "Deleted buildings do not refund their materials.",
          ],
          keywords: "delete remove erase destroy clear objects",
        },
      ],
    },
    {
      id: "tools",
      title: "Planning tools",
      intro: "Tools for planning new builds and fixing old ones. They open in the panel on the right.",
      topics: [
        {
          id: "tools-menu",
          title: "Open a tool",
          lead: "Click <b>Tools</b> in the top bar to see every tool and open one in the right panel.",
          figures: [{ img: "tools", caption: "The Tools menu." }],
          side: true,
          steps: [
            "Click <b>Tools</b> in the top bar and pick a tool.",
            "The <b>&lsaquo;</b> button in a tool's header goes back to the list. <b>&times;</b> or the Tools button closes it.",
            "You can also type a tool's name in the search bar.",
          ],
          keywords: "tools menu panel open dock",
        },
        {
          id: "measure",
          title: "Measure distances and areas",
          lead: "Draw a line, circle, rectangle or freehand shape to read its length and area, in metres and in foundations.",
          figures: [{ img: "measure", caption: "A line and a circle, with their measurements listed on the right." }],
          steps: [
            "Open <b>Tools &rarr; Measure</b> and pick a shape.",
            "<b>Line</b>: click to add points. Double-click or press <kbd>Enter</kbd> to finish; click the first point to close it into an area.",
            "<b>Circle</b>: drag from the centre outwards. <b>Rectangle</b>: drag from corner to corner. <b>Freehand</b>: hold and draw.",
            "Each measurement is listed in the panel with its length, area and size in foundations. Use the <b>magnifier</b> to zoom to it and <b>&times;</b> to delete it.",
          ],
          tips: [
            "Hold <kbd>Space</kbd> to pan the map while a drag shape is armed. <kbd>Shift</kbd> snaps lines to 45° and makes rectangles square. <kbd>Backspace</kbd> removes the last point of a line.",
            "Measurements stay on the map while the tool is closed, until you delete them.",
          ],
          keywords: "measure distance length area ruler line circle rectangle freehand foundations metres meters radius",
        },
        {
          id: "network",
          title: "Optimal network finder",
          lead: "Find the shortest set of links joining a group of points: where your belts, rails or power lines should run.",
          figures: [{ img: "network", caption: "Eight points joined by the shortest possible network (3,571 m in total)." }],
          steps: [
            "Open <b>Tools &rarr; Optimal network finder</b>.",
            "Add points: click <b>Click map to add</b> and click the map (clicking a building takes its exact position), click <b>Add selection</b> to add every selected object, or type <b>X</b> and <b>Y</b> and click <b>Add</b>. Press <kbd>Esc</kbd> when done.",
            "Choose a link style: <b>Straight</b> links, or <b>X / Y only</b> for links that follow the grid.",
            "Click <b>Compute network</b>. The total length is shown in the panel; point at a link on the map to see its length.",
          ],
          tips: [
            "Make one point the <b>destination</b> (the target button on its row), then use the slider to trade a shorter network for shorter trips to that point.",
            "<b>Add junctions</b> lets the network branch between your points (where a splitter, merger or pole would go), which can make it shorter.",
            "<b>Copy points &amp; links</b> copies the result as text.",
          ],
          keywords: "network emst minimum spanning tree shortest path links belts rails power lines plan route junction steiner destination",
        },
        {
          id: "site-finder",
          title: "Resource site finder",
          lead: "List the resources a new factory needs, and find where nodes supplying all of them sit closest together.",
          figures: [{ img: "site-finder", caption: "Iron, coal and limestone: the best 5 sites, tightest first." }],
          steps: [
            "Open <b>Tools &rarr; Resource site finder</b>.",
            "For each resource, enter the rate you need per minute and pick the resource. <b>+ Add resource</b> adds a row.",
            "Click <b>Find sites</b>. The best sites are listed, tightest first, with the nodes each one uses. Click a site to see it on the map.",
          ],
          tips: [
            "Open <b>Extraction settings</b> to set the miner, clock speed and belt or pipe limit. They default to the best your save has unlocked, fully overclocked.",
            "Nodes you already mine are skipped unless you untick that option. Water is not included.",
          ],
          keywords: "resource site finder nodes miners location base where build coal iron rate per minute extraction",
        },
        {
          id: "bottlenecks",
          title: "Bottleneck finder",
          lead: "List every belt line slowed down by a slower belt or lift somewhere along it.",
          figures: [{ img: "bottlenecks", caption: "Lines with a slow segment, worst first. Warning pins mark each slow segment." }],
          steps: [
            "Open <b>Tools &rarr; Bottleneck finder</b>. Your save is scanned, and the lines are listed worst first.",
            "Each row shows the line's real speed and how many of its segments limit it. Click a row to see the line on the map, its slow segments in red.",
            "Untick <b>Pin every slow segment on the map</b> to hide the warning pins.",
            "While a line is traced, <b>Hide bottlenecks</b> at the top of the map removes the trace and every warning pin at once.",
          ],
          tips: [
            "A line is the stretch of belt between two splitters, mergers or machines. Pipes are not checked.",
          ],
          keywords: "bottleneck slow belt lift mark speed throughput limiting conveyor upgrade",
        },
      ],
    },
    {
      id: "progress",
      title: "Progression",
      intro: "See how far your save has come, and what is still left to unlock.",
      topics: [
        {
          id: "progression",
          title: "Research, recipes, shop and milestones",
          lead: "The <b>Progression</b> menu shows your MAM research, alternate recipes, AWESOME Shop purchases, HUB milestones and Space Elevator phase.",
          figures: [
            { img: "progression-menu", caption: "The Progression menu in the top bar." },
            { img: "progression", caption: "MAM research, tree by tree." },
          ],
          pair: true,
          steps: [
            "Click <b>Progression</b> in the top bar and pick a view.",
            "Everything is listed, with the parts you have not unlocked yet dimmed, so you can see what is left.",
          ],
          keywords: "progression mam research alternate recipes hard drive awesome shop coupons hub milestones tiers space elevator phase unlocks",
        },
      ],
    },
    {
      id: "keys",
      title: "Keyboard shortcuts",
      intro: "Every shortcut in one place.",
      topics: [
        {
          id: "shortcuts",
          title: "Shortcuts",
          lead: "Shortcuts work when you are not typing in a field.",
          shortcuts: [
            ["General", [
              [["Ctrl", "F"], "Search"],
              [["?"], "Open this guide (also F1)"],
              [["Esc"], "Close the topmost menu, tool or highlight"],
            ]],
            ["Selecting", [
              [["Right-drag"], "Select with a box"],
              [["Ctrl", "Right-drag"], "Add a box to the selection"],
              [["Ctrl", "Click"], "Add or remove one object"],
              [["Ctrl", "A"], "Select everything visible"],
            ]],
            ["Editing", [
              [["Ctrl", "C"], "Copy the selection"],
              [["Ctrl", "V"], "Paste"],
              [["R"], "Rotate 90° while moving or pasting"],
              [["Enter"], "Apply a paste"],
              [["Ctrl", "Z"], "Undo"],
              [["Ctrl", "Y"], "Redo (also Ctrl+Shift+Z)"],
            ]],
            ["Measuring", [
              [["Enter"], "Finish a line"],
              [["Backspace"], "Remove a line's last point"],
              [["Shift"], "Snap to 45° / square"],
              [["Space"], "Hold to pan while drawing"],
            ]],
          ],
          keywords: "keyboard shortcuts keys hotkeys ctrl",
        },
      ],
    },
  ];

  // The overview screenshot's numbered markers: position in % of the image,
  // and what each part is. Positions come from the 1600x900 capture.
  var CALLOUTS = [
    { x: 18.9, y: 2.7, label: "Menu and <b>How to use</b>", text: "&#9776; hides the left panel. <b>How to use</b> opens this guide." },
    { x: 31.4, y: 2.7, label: "Search bar", text: "Find items, buildings, vehicles and tools. <a data-help-link=\"search-bar\">More</a>" },
    { x: 73.6, y: 2.7, label: "Tools, Depot, Progression", text: "Planning tools, your Dimensional Depot and your unlocks. <a data-help-link=\"tools-menu\">More</a>" },
    { x: 17.5, y: 30, label: "Layers", text: "Show or hide each category of objects. <a data-help-link=\"layers\">More</a>" },
    { x: 17.5, y: 92, label: "Save file", text: "Open a save, see its details, download your edits. <a data-help-link=\"load\">More</a>" },
    { x: 55, y: 50, label: "The map", text: "Drag to pan, scroll to zoom, point at anything to inspect it. <a data-help-link=\"inspect\">More</a>" },
    { x: 95.5, y: 30, label: "Altitude filter", text: "Show only one range of heights. <a data-help-link=\"altitude\">More</a>" },
  ];

  // ---- Rendering ----------------------------------------------------------------

  var dialog = UI.dialog("helpModal");
  if (!dialog) {
    return;
  }
  var nav = document.getElementById("helpNav");
  var content = document.getElementById("helpContent");
  var filterInput = document.getElementById("helpFilter");
  var emptyNote = document.getElementById("helpEmpty");
  var lightbox = document.getElementById("helpLightbox");
  var lightboxImg = document.getElementById("helpLightboxImg");
  var lightboxCaption = document.getElementById("helpLightboxCaption");
  var helpButton = document.getElementById("helpButton");

  var built = false;
  var topicEls = {};   // id -> <article>
  var navLinks = {};   // id -> nav <button>
  var categoryEls = []; // [{cat, section, navGroup, topics: [{topic, article, link, text}]}]

  function html(tag, className, markup) {
    var e = el(tag, className);
    e.innerHTML = markup; // Authored content above, never save data.
    return e;
  }

  function figureFor(fig) {
    var size = IMAGES[fig.img] || [1200, 800];
    var figure = el("figure", "helpFigure");
    var button = el("button", "helpFigureZoom");
    button.type = "button";
    button.title = "Enlarge";
    var img = document.createElement("img");
    img.src = "help/" + fig.img + ".webp";
    img.width = size[0];
    img.height = size[1];
    img.alt = fig.caption || "";
    img.loading = "lazy";
    img.decoding = "async";
    button.appendChild(img);
    button.addEventListener("click", function() { openLightbox(img.src, fig.caption); });
    figure.appendChild(button);
    if (fig.caption) {
      figure.appendChild(html("figcaption", null, fig.caption));
    }
    return figure;
  }

  function calloutFigure() {
    var wrap = el("div", "helpCallouts");
    var figure = el("figure", "helpFigure helpFigureOverview");
    var frame = el("div", "helpCalloutFrame");
    var img = document.createElement("img");
    img.src = "help/overview.webp";
    img.width = IMAGES.overview[0];
    img.height = IMAGES.overview[1];
    img.alt = "The whole screen with a factory loaded";
    img.loading = "lazy";
    img.decoding = "async";
    frame.appendChild(img);
    CALLOUTS.forEach(function(c, i) {
      var dot = el("span", "helpCalloutDot", String(i + 1));
      dot.style.left = c.x + "%";
      dot.style.top = c.y + "%";
      dot.setAttribute("aria-hidden", "true");
      frame.appendChild(dot);
    });
    figure.appendChild(frame);
    wrap.appendChild(figure);
    var legend = el("ol", "helpCalloutLegend");
    CALLOUTS.forEach(function(c) {
      var li = el("li");
      li.appendChild(html("span", "helpCalloutLabel", c.label));
      li.appendChild(html("span", "helpCalloutText", c.text));
      legend.appendChild(li);
    });
    wrap.appendChild(legend);
    return wrap;
  }

  function keysFor(keys) {
    var span = el("span", "helpKeys");
    keys.forEach(function(k, i) {
      if (i > 0) {
        span.appendChild(el("span", "helpKeyPlus", "+"));
      }
      span.appendChild(el("kbd", null, k));
    });
    return span;
  }

  function shortcutsFor(groups) {
    var grid = el("div", "helpShortcutGrid");
    groups.forEach(function(group) {
      var block = el("div", "helpShortcutGroup");
      block.appendChild(el("div", "helpShortcutTitle", group[0]));
      group[1].forEach(function(row) {
        var line = el("div", "helpShortcutRow");
        line.appendChild(keysFor(row[0]));
        line.appendChild(el("span", "helpShortcutDesc", row[1]));
        block.appendChild(line);
      });
      grid.appendChild(block);
    });
    return grid;
  }

  function listBlock(className, title, items) {
    var block = el("div", className);
    block.appendChild(el("h4", null, title));
    var list = el(className === "helpSteps" ? "ol" : "ul");
    items.forEach(function(item) { list.appendChild(html("li", null, item)); });
    block.appendChild(list);
    return block;
  }

  function renderTopic(topic) {
    var article = el("article", "helpTopic");
    article.id = "help-topic-" + topic.id;
    article.dataset.topic = topic.id;
    article.appendChild(el("h3", "helpTopicTitle", topic.title));
    if (topic.lead) {
      article.appendChild(html("p", "helpLead", topic.lead));
    }

    var figures = topic.figures || [];
    var text = el("div", "helpTopicText");
    if (topic.steps) {
      text.appendChild(listBlock("helpSteps", "How to use it", topic.steps));
    }
    if (topic.tips) {
      text.appendChild(listBlock("helpTips", "Good to know", topic.tips));
    }

    if (topic.callouts) {
      article.appendChild(calloutFigure());
    } else if (topic.side && figures.length === 1) {
      var row = el("div", "helpSideBySide");
      row.appendChild(text);
      row.appendChild(figureFor(figures[0]));
      article.appendChild(row);
      return article;
    } else if (figures.length) {
      var strip = el("div", "helpFigures" + (topic.pair ? " helpFiguresPair" : ""));
      figures.forEach(function(f) { strip.appendChild(figureFor(f)); });
      article.appendChild(strip);
    }
    if (topic.shortcuts) {
      article.appendChild(shortcutsFor(topic.shortcuts));
    }
    article.appendChild(text);
    return article;
  }

  function searchableText(topic) {
    var parts = [topic.title, topic.lead || "", topic.keywords || ""];
    (topic.steps || []).forEach(function(s) { parts.push(s); });
    (topic.tips || []).forEach(function(s) { parts.push(s); });
    (topic.figures || []).forEach(function(f) { parts.push(f.caption || ""); });
    (topic.shortcuts || []).forEach(function(g) {
      parts.push(g[0]);
      g[1].forEach(function(r) { parts.push(r[0].join(" ") + " " + r[1]); });
    });
    var scratch = document.createElement("div");
    scratch.innerHTML = parts.join(" ");
    return (scratch.textContent || "").toLowerCase();
  }

  function build() {
    if (built) {
      return;
    }
    built = true;
    CATEGORIES.forEach(function(cat) {
      var navGroup = el("div", "helpNavGroup");
      var navHead = el("button", "helpNavCategory");
      navHead.type = "button";
      var navIcon = el("span", "helpNavIcon");
      navIcon.appendChild(UI.svg(ICON[cat.id] || ICON.start, 15));
      navHead.appendChild(navIcon);
      navHead.appendChild(el("span", null, cat.title));
      navGroup.appendChild(navHead);

      var section = el("section", "helpCategory");
      section.id = "help-category-" + cat.id;
      var head = el("header", "helpCategoryHead");
      var headIcon = el("span", "helpCategoryIcon");
      headIcon.appendChild(UI.svg(ICON[cat.id] || ICON.start, 20));
      head.appendChild(headIcon);
      var headText = el("div", "helpCategoryHeadText");
      headText.appendChild(el("h2", "helpCategoryTitle", cat.title));
      headText.appendChild(el("p", "helpCategoryIntro", cat.intro));
      head.appendChild(headText);
      section.appendChild(head);

      var entry = { cat: cat, section: section, navGroup: navGroup, topics: [] };
      cat.topics.forEach(function(topic) {
        var article = renderTopic(topic);
        section.appendChild(article);
        topicEls[topic.id] = article;

        var link = el("button", "helpNavTopic", topic.title);
        link.type = "button";
        link.addEventListener("click", function() { goTo(topic.id); });
        navGroup.appendChild(link);
        navLinks[topic.id] = link;

        entry.topics.push({ topic: topic, article: article, link: link, text: searchableText(topic) });
      });
      navHead.addEventListener("click", function() {
        var first = entry.topics.filter(function(t) { return !t.article.hidden; })[0];
        if (first) {
          goTo(first.topic.id);
        }
      });
      nav.appendChild(navGroup);
      content.insertBefore(section, emptyNote);
      categoryEls.push(entry);
    });

    // In-text cross references: <a data-help-link="topic-id">.
    content.addEventListener("click", function(e) {
      var a = e.target.closest("[data-help-link]");
      if (a) {
        e.preventDefault();
        clearFilter();
        goTo(a.getAttribute("data-help-link"));
      }
    });
    content.addEventListener("scroll", scheduleSpy, { passive: true });
  }

  // ---- Navigation -------------------------------------------------------------

  var activeId = null;
  var spyQueued = false;
  var scrollingTo = null; // While a smooth scroll runs, the spy keeps its target lit.

  function setActive(id) {
    if (id === activeId) {
      return;
    }
    if (activeId && navLinks[activeId]) {
      navLinks[activeId].classList.remove("active");
      navLinks[activeId].removeAttribute("aria-current");
    }
    activeId = id;
    var link = navLinks[id];
    if (link) {
      link.classList.add("active");
      link.setAttribute("aria-current", "true");
      // Keep the lit entry in view inside the index without scrolling the page.
      var top = link.offsetTop - nav.offsetTop;
      if (top < nav.scrollTop + 40 || top > nav.scrollTop + nav.clientHeight - 60) {
        nav.scrollTop = top - nav.clientHeight / 3;
      }
    }
  }

  function goTo(id) {
    var article = topicEls[id];
    if (!article) {
      return;
    }
    if (article.hidden) {
      clearFilter();
    }
    setActive(id);
    scrollingTo = id;
    var top = article.offsetTop - content.offsetTop - 12;
    // A category's first topic: show the category header too.
    var section = article.parentNode;
    if (section.querySelector(".helpTopic") === article) {
      top = section.offsetTop - content.offsetTop;
    }
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    content.scrollTo({ top: top, behavior: reduce || !dialog.isOpen() ? "auto" : "smooth" });
    clearTimeout(goTo.timer);
    goTo.timer = setTimeout(function() { scrollingTo = null; }, 700);
  }

  function scheduleSpy() {
    if (spyQueued) {
      return;
    }
    spyQueued = true;
    requestAnimationFrame(function() {
      spyQueued = false;
      if (scrollingTo) {
        return;
      }
      // The last visible topic whose top has passed the upper third of the view.
      var line = content.getBoundingClientRect().top + content.clientHeight * 0.3;
      var current = null;
      for (var i = 0; i < categoryEls.length; i++) {
        var topics = categoryEls[i].topics;
        for (var j = 0; j < topics.length; j++) {
          var article = topics[j].article;
          if (article.hidden) {
            continue;
          }
          if (article.getBoundingClientRect().top <= line || current === null) {
            current = topics[j].topic.id;
          } else {
            setActive(current);
            return;
          }
        }
      }
      // At the very bottom, the last topic can be too short to reach the line.
      if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) {
        var visible = Object.keys(topicEls).filter(function(k) { return !topicEls[k].hidden; });
        current = visible[visible.length - 1] || current;
      }
      if (current) {
        setActive(current);
      }
    });
  }

  // ---- Filter -----------------------------------------------------------------

  function applyFilter() {
    var words = filterInput.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    var any = false;
    categoryEls.forEach(function(entry) {
      var shown = 0;
      entry.topics.forEach(function(t) {
        var match = words.every(function(w) { return t.text.indexOf(w) >= 0; });
        t.article.hidden = !match;
        t.link.hidden = !match;
        if (match) {
          shown++;
        }
      });
      entry.section.hidden = shown === 0;
      entry.navGroup.hidden = shown === 0;
      any = any || shown > 0;
    });
    emptyNote.hidden = any;
    if (!any) {
      document.getElementById("helpEmptyQuery").textContent = filterInput.value.trim();
    }
    content.scrollTop = 0;
    activeId && navLinks[activeId] && navLinks[activeId].classList.remove("active");
    activeId = null;
    scheduleSpy();
  }

  function clearFilter() {
    if (filterInput.value) {
      filterInput.value = "";
      applyFilter();
    }
  }

  filterInput.addEventListener("input", applyFilter);
  filterInput.addEventListener("keydown", function(e) {
    if (e.key === "Escape" && filterInput.value) {
      e.preventDefault(); // Clear the field first; the next Escape closes the guide.
      e.stopPropagation();
      clearFilter();
    } else if (e.key === "Enter") {
      var first = Object.keys(topicEls).filter(function(k) { return !topicEls[k].hidden; })[0];
      if (first) {
        goTo(first);
      }
    }
  });
  document.getElementById("helpEmptyClear").addEventListener("click", function() {
    clearFilter();
    filterInput.focus();
  });

  // ---- Lightbox ---------------------------------------------------------------

  function openLightbox(src, caption) {
    lightboxImg.src = src;
    lightboxImg.alt = caption || "";
    lightboxCaption.innerHTML = caption || "";
    lightbox.hidden = false;
    lightbox.focus();
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.removeAttribute("src");
  }

  lightbox.addEventListener("click", closeLightbox);
  // Escape inside the dialog: shut the enlarged picture, not the whole guide.
  dialog.el.addEventListener("cancel", function(e) {
    if (!lightbox.hidden) {
      e.preventDefault();
      closeLightbox();
    }
  });
  dialog.onClose(closeLightbox);

  // ---- Opening ------------------------------------------------------------------

  var SEEN_KEY = "satisfactorymap.helpSeen";

  function markSeen() {
    if (helpButton) {
      helpButton.classList.remove("is-new");
    }
    try { localStorage.setItem(SEEN_KEY, "1"); } catch (err) { /* private mode */ }
  }

  // Open the guide, optionally at one topic (an id from CATEGORIES).
  // Where the reader was when the guide closed. A closed <dialog> is
  // display:none, which drops its scroll positions -- and it is already
  // hidden when "close" fires, too late to read them -- so they are recorded
  // as they change instead.
  var savedScroll = 0;
  var savedNavScroll = 0;
  content.addEventListener("scroll", function() {
    if (dialog.isOpen()) {
      savedScroll = content.scrollTop;
    }
  }, { passive: true });
  nav.addEventListener("scroll", function() {
    if (dialog.isOpen()) {
      savedNavScroll = nav.scrollTop;
    }
  }, { passive: true });

  // Open the guide at one topic (an id from CATEGORIES), or with no topic,
  // back where the reader left it (filter included).
  Help.open = function(topicId) {
    build();
    if (window.ContextMenu) {
      ContextMenu.hide();
    }
    dialog.open();
    markSeen();
    if (topicId && topicEls[topicId]) {
      goTo(topicId);
    } else {
      nav.scrollTop = savedNavScroll;
      content.scrollTop = savedScroll;
      scrollingTo = null;
      scheduleSpy(); // Re-derives the lit index entry from the restored scroll.
    }
  };

  Help.topics = function() {
    var ids = [];
    CATEGORIES.forEach(function(c) { c.topics.forEach(function(t) { ids.push(t.id); }); });
    return ids;
  };

  if (helpButton) {
    helpButton.addEventListener("click", function() { Help.open(); });
    var seen = false;
    try { seen = localStorage.getItem(SEEN_KEY) === "1"; } catch (err) { /* private mode */ }
    if (!seen) {
      helpButton.classList.add("is-new"); // A quiet dot until the guide is first opened.
    }
  }

  // ? (Shift+/) or F1 opens the guide, unless the user is typing.
  document.addEventListener("keydown", function(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    if (e.key !== "?" && e.key !== "F1") {
      return;
    }
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
      return;
    }
    if (UI.anyDialogOpen() && !dialog.isOpen()) {
      return;
    }
    e.preventDefault();
    if (!dialog.isOpen()) {
      Help.open();
    }
  });

  // #help or #help/<topic> in the address opens the guide on load.
  var match = /^#help(?:\/([\w-]+))?$/.exec(window.location.hash);
  if (match) {
    setTimeout(function() { Help.open(match[1]); }, 0);
  }
})();
