// Live Site Map.
// Shows nothing unless it is opened from the map's link. The link ends in a code; the map's
// database checks it, never this page, and every piece of data is read with it. Text from the
// data is always put on the page as text (never as HTML).
(function () {
    "use strict";

    // A contracts manager or engineer is drawn in their own colour from the ERP, which comes with
    // the map's data. Anyone without one gets a colour from this list, given out in name order.
    var PALETTE = [
        "#d32f2f", "#1976d2", "#388e3c", "#f57c00", "#7b1fa2", "#00838f", "#c2185b", "#5d4037",
        "#303f9f", "#689f38", "#e64a19", "#0097a7", "#512da8", "#827717", "#455a64", "#ad1457",
        "#00796b", "#ef6c00", "#283593", "#558b2f", "#6d4c41", "#4527a0", "#0277bd", "#9e9d24"
    ];
    var UNASSIGNED = "Unassigned";
    var UNASSIGNED_COLOUR = "#757575";
    var HEX_COLOUR = /^#[0-9a-f]{6}$/i;
    var DARK_TEXT = "#222222";  // writing on, or in place of, a colour too pale for white

    // A pin is a dot on the site with its job number on a tag beside it. These match style.css.
    var DOT_RADIUS = 8;
    var TAG_GAP = 3;
    var TAG_HEIGHT = 18;
    var TAG_PADDING = 12;       // left and right padding plus the border
    var TAG_SIDES = ["tag-right", "tag-left", "tag-top", "tag-bottom"];
    var MAX_RESULTS = 30;
    var LINK_KEY = "liveSiteMap.link";
    var PREFS_KEY = "liveSiteMap.prefs";

    var client = null;
    var map = null;
    var linkCode = "";          // the code off the end of the map's link

    var siteLayer = null;       // the pins that pass the filters
    var outlineLayer = null;    // their outlines
    var sites = [];             // { data, colour, marker, outline, searchText }
    var featureGroups = {};     // layer name -> Leaflet layer group

    var filters = {
        divisions: {},          // name -> shown
        statuses: {},
        managers: {},
        engineers: {},
        outlines: true,
        text: ""
    };

    // ---------------------------------------------------------------- small helpers

    function byId(id) {
        return document.getElementById(id);
    }

    function make(tag, className, text) {
        var element = document.createElement(tag);
        if (className) { element.className = className; }
        if (text !== undefined && text !== null) { element.textContent = String(text); }
        return element;
    }

    function clear(element) {
        while (element.firstChild) { element.removeChild(element.firstChild); }
    }

    function textOf(value) {
        if (value === null || value === undefined) { return ""; }
        return String(value).trim();
    }

    function setStatus(message) {
        var bar = byId("statusBar");
        if (message) {
            bar.textContent = message;
            bar.hidden = false;
        } else {
            bar.hidden = true;
        }
    }

    // The card shown instead of the map: no link, a link that has stopped working, or a fault.
    function showSignIn(message, problem) {
        byId("app").hidden = true;
        byId("signIn").hidden = false;
        byId("signInText").textContent = message || "This map opens from its link. Ask the IT department for the link.";
        var problemBox = byId("signInProblem");
        problemBox.textContent = problem || "";
        problemBox.hidden = !problem;
    }

    function showApp() {
        byId("signIn").hidden = true;
        byId("app").hidden = false;
    }

    // Job numbers are mostly whole numbers: sort those as numbers, the rest as text after them.
    function compareJobNumbers(a, b) {
        var numberA = parseFloat(a);
        var numberB = parseFloat(b);
        var isA = !isNaN(numberA);
        var isB = !isNaN(numberB);
        if (isA && isB && numberA !== numberB) { return numberA - numberB; }
        if (isA && !isB) { return -1; }
        if (!isA && isB) { return 1; }
        return String(a).localeCompare(String(b));
    }

    // ---------------------------------------------------------------- what this person chose last time

    // Kept on the device: the names unticked in each list, the layers switched off and the
    // sections folded away. Names are kept as "off" so anything new shows without being asked.
    var prefs = {
        off: { divisions: [], statuses: [], managers: [], engineers: [] },
        layersOff: [],
        outlinesOff: false,
        collapsed: [],
        colourBy: "manager",    // or "engineer"
        satellite: false,       // the satellite view instead of the map
        routeFromHere: false    // route planner: start from where the person is
    };
    var layerShown = {};        // drawn feature layer -> shown

    function namesIn(value) {
        var names = [];
        if (Array.isArray(value)) {
            for (var i = 0; i < value.length; i++) {
                if (typeof value[i] === "string") { names.push(value[i]); }
            }
        }
        return names;
    }

    function loadPrefs() {
        var saved = null;
        try {
            saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || "null");
        } catch (problem) {
            saved = null;
        }
        if (!saved || typeof saved !== "object") { return; }

        var off = (saved.off && typeof saved.off === "object") ? saved.off : {};
        prefs.off.divisions = namesIn(off.divisions);
        prefs.off.statuses = namesIn(off.statuses);
        prefs.off.managers = namesIn(off.managers);
        prefs.off.engineers = namesIn(off.engineers);
        prefs.layersOff = namesIn(saved.layersOff);
        prefs.outlinesOff = saved.outlinesOff === true;
        prefs.collapsed = namesIn(saved.collapsed);
        prefs.colourBy = saved.colourBy === "engineer" ? "engineer" : "manager";
        prefs.satellite = saved.satellite === true;
        prefs.routeFromHere = saved.routeFromHere === true;
    }

    function savePrefs() {
        var i, names;
        for (i = 0; i < LISTS.length; i++) {
            var chosen = filters[LISTS[i].name];
            var off = [];
            names = Object.keys(chosen);
            for (var j = 0; j < names.length; j++) {
                if (!chosen[names[j]]) { off.push(names[j]); }
            }
            prefs.off[LISTS[i].name] = off;
        }

        prefs.layersOff = [];
        names = Object.keys(layerShown);
        for (i = 0; i < names.length; i++) {
            if (!layerShown[names[i]]) { prefs.layersOff.push(names[i]); }
        }
        prefs.outlinesOff = !filters.outlines;

        prefs.collapsed = [];
        var groups = document.querySelectorAll(".group.collapsed");
        for (i = 0; i < groups.length; i++) {
            prefs.collapsed.push(groups[i].getAttribute("data-group"));
        }

        try {
            window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
        } catch (problem) {
            // The choices just won't be remembered.
        }
    }

    // ---------------------------------------------------------------- the link

    function savedCode() {
        try {
            return textOf(window.localStorage.getItem(LINK_KEY));
        } catch (problem) {
            return "";
        }
    }

    function keepCode(value) {
        try {
            if (value) {
                window.localStorage.setItem(LINK_KEY, value);
            } else {
                window.localStorage.removeItem(LINK_KEY);
            }
        } catch (problem) {
            // The code just won't be remembered: the link is needed again next time.
        }
    }

    // The link people are given ends in the code: .../Maps/#code. What follows the # is never
    // sent to the site that serves this page. The code is kept on this device, so the plain
    // address works here afterwards. It also stays on the end of the address, so a bookmark or
    // a shortcut on a phone's home screen carries it: a home screen shortcut can have a memory
    // of its own, with no code kept in it.
    function codeFromAddress() {
        var code = textOf(window.location.hash).replace(/^#/, "");
        if (!code) { return ""; }
        if (/^[0-9a-fA-F-]{32,36}$/.test(code)) { return code; }

        // Not a code at all: off the address it comes.
        setAddressCode("");
        return "";
    }

    // Puts the code on the end of the address, or takes whatever is there off (blank).
    function setAddressCode(code) {
        if (!window.history || !window.history.replaceState) { return; }
        if (textOf(window.location.hash).replace(/^#/, "") === code) { return; }
        try {
            window.history.replaceState(null, "", window.location.pathname + window.location.search + (code ? "#" + code : ""));
        } catch (problem) {
            // The address just stays as it was.
        }
    }

    // ---------------------------------------------------------------- opened from a home screen

    // From a phone's home screen the map opens full screen, with no browser around it and so no
    // way to refresh. A phone also brings it back as it was left, perhaps days ago. So when it
    // comes back into view after a while it loads itself again, and opens where it was.
    var VIEW_KEY = "liveSiteMap.view";
    var REFRESH_AFTER = 15 * 60 * 1000;
    var loadedAt = 0;

    function isHomeScreenApp() {
        return window.navigator.standalone === true ||
               (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
    }

    function refreshIfStale() {
        if (document.visibilityState !== "visible" || !map || !loadedAt || !isHomeScreenApp()) { return; }
        if (Date.now() - loadedAt < REFRESH_AFTER) { return; }
        try {
            var centre = map.getCenter();
            window.sessionStorage.setItem(VIEW_KEY, JSON.stringify({ lat: centre.lat, lng: centre.lng, zoom: map.getZoom() }));
        } catch (problem) {
            // It just opens showing every site.
        }
        window.location.reload();
    }

    // After such a refresh: back to the part of the map that was showing.
    function restoreView() {
        var view = null;
        try {
            view = JSON.parse(window.sessionStorage.getItem(VIEW_KEY) || "null");
            window.sessionStorage.removeItem(VIEW_KEY);
        } catch (problem) {
            view = null;
        }
        if (!view || typeof view.lat !== "number" || typeof view.lng !== "number" || typeof view.zoom !== "number") { return; }
        if (isNaN(view.lat) || isNaN(view.lng) || isNaN(view.zoom)) { return; }
        map.setView([view.lat, view.lng], view.zoom, { animate: false });
    }

    // ---------------------------------------------------------------- reading the data

    async function loadMap() {
        setStatus("Loading the sites…");

        var result;
        try {
            result = await client.rpc("live_map_read", { link: linkCode });
        } catch (problem) {
            result = { error: problem };
        }

        if (result.error || !result.data) {
            setStatus("The map could not be loaded. Refresh the page to try again.");
            return;
        }
        if (!result.data.ok) {
            // Not the map's link, or a new link has been made since this one.
            linkCode = "";
            keepCode("");
            setAddressCode("");
            showSignIn("This link no longer works. Ask the IT department for the new one.", "");
            return;
        }

        // The link is good: it goes on the end of the address if it isn't there already.
        setAddressCode(linkCode);
        loadedAt = Date.now();

        var siteRows = result.data.sites || [];
        var featureRows = result.data.features || [];
        var updateRows = result.data.update ? [result.data.update] : [];

        buildMap();
        showUpdated(updateRows);

        if (siteRows.length === 0) {
            setStatus("There are no sites to show. The map has not been updated yet.");
            return;
        }

        addFeatures(featureRows);
        addSites(siteRows, result.data.update ? result.data.update.colours : null);
        buildPanel();
        applyFilters();
        fitToSites();
        restoreView();
        setStatus("");
    }

    function showUpdated(updateRows) {
        var box = byId("updatedText");
        if (!updateRows || updateRows.length === 0 || !updateRows[0].updated_at) {
            box.textContent = "";
            return;
        }
        var row = updateRows[0];
        var when = new Date(row.updated_at);
        var text = "Updated " + when.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) +
                   " " + when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
        if (textOf(row.updated_by)) { text += " by " + textOf(row.updated_by); }
        box.textContent = text;
    }

    // ---------------------------------------------------------------- the map

    var streetView = null;      // the ordinary map
    var satelliteView = null;   // satellite photographs with place names
    var viewButton = null;

    // Shows the map or the satellite view, whichever is chosen, and words the button to match.
    function showView() {
        var wanted = prefs.satellite ? satelliteView : streetView;
        var other = prefs.satellite ? streetView : satelliteView;
        if (map.hasLayer(other)) { map.removeLayer(other); }
        if (!map.hasLayer(wanted)) { map.addLayer(wanted); }

        viewButton.textContent = prefs.satellite ? "Map" : "Satellite";
        viewButton.title = prefs.satellite ? "Switch to the map" : "Switch to the satellite view";
    }

    function buildMap() {
        if (map) { return; }

        map = L.map("map", { zoomControl: true }).setView([56.0, -3.9], 8);

        streetView = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 19,
            attribution: "&copy; OpenStreetMap contributors"
        });

        // Satellite: the photographs, with place names over them so it is clear where you are.
        var esri = "https://server.arcgisonline.com/ArcGIS/rest/services/";
        satelliteView = L.layerGroup([
            L.tileLayer(esri + "World_Imagery/MapServer/tile/{z}/{y}/{x}", {
                maxZoom: 19,
                maxNativeZoom: 18,
                attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics"
            }),
            L.tileLayer(esri + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
                maxZoom: 19,
                maxNativeZoom: 18,
                zIndex: 2
            })
        ]);

        // The button, top right, that switches between the two. It names the view it goes to.
        var ViewSwitch = L.Control.extend({
            options: { position: "topright" },
            onAdd: function () {
                viewButton = L.DomUtil.create("button", "view-switch");
                viewButton.type = "button";
                L.DomEvent.disableClickPropagation(viewButton);
                L.DomEvent.on(viewButton, "click", function () {
                    prefs.satellite = !prefs.satellite;
                    showView();
                    savePrefs();
                });
                return viewButton;
            }
        });
        map.addControl(new ViewSwitch());
        showView();

        // The button, bottom right, that shows where the person is.
        var HereButton = L.Control.extend({
            options: { position: "bottomright" },
            onAdd: function () {
                hereButton = L.DomUtil.create("button", "here-button");
                hereButton.type = "button";
                hereButton.title = "Show where I am";
                hereButton.setAttribute("aria-label", "Show where I am");
                hereButton.innerHTML =
                    '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
                    '<circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"></circle>' +
                    '<path d="M12 2v3M12 19v3M2 12h3M19 12h3"></path></svg>';
                L.DomEvent.disableClickPropagation(hereButton);
                L.DomEvent.on(hereButton, "click", showWhereIAm);
                return hereButton;
            }
        });
        map.addControl(new HereButton());

        // Where the person is goes over everything but the pop-ups, and is never in the way of a click.
        map.createPane("here");
        map.getPane("here").style.zIndex = 650;
        map.getPane("here").style.pointerEvents = "none";
        hereLayer = L.layerGroup().addTo(map);

        // Drawn features (circles and the like) sit under the sites, so a site can always be clicked.
        map.createPane("features");
        map.getPane("features").style.zIndex = 350;

        // A planned route's line goes over the drawn features and under the sites.
        map.createPane("route");
        map.getPane("route").style.zIndex = 380;
        map.getPane("route").style.pointerEvents = "none";
        routeLayer = L.layerGroup();

        outlineLayer = L.layerGroup().addTo(map);
        siteLayer = L.layerGroup().addTo(map);

        map.on("zoomend moveend resize", arrangeTags);

        // On a phone the panel lies over the map, so a tap on the map itself (not on a pin) puts
        // it away. On a wide screen the panel sits beside the map and stays where it is.
        // The route planner's sheet stays: the map is tapped all the time to pick sites.
        map.on("click", function () {
            if (isPhone() && !routeMode) { setPanel(false); }
        });
    }

    // The width a job number takes on a tag, measured once per site.
    var measurer = null;

    function tagWidth(text) {
        if (!measurer) {
            measurer = document.createElement("canvas").getContext("2d");
            measurer.font = "600 12px " + window.getComputedStyle(document.body).fontFamily;
        }
        return Math.ceil(measurer.measureText(text).width) + TAG_PADDING;
    }

    // Where a site's tag would sit for each side, as a box around the site's point on screen.
    function tagBox(x, y, width, side) {
        var reach = DOT_RADIUS + TAG_GAP;
        var left, top;
        if (side === "tag-right") {
            left = x + reach; top = y - TAG_HEIGHT / 2;
        } else if (side === "tag-left") {
            left = x - reach - width; top = y - TAG_HEIGHT / 2;
        } else if (side === "tag-top") {
            left = x - width / 2; top = y - reach - TAG_HEIGHT;
        } else {
            left = x - width / 2; top = y + reach;
        }
        return { left: left, top: top, right: left + width, bottom: top + TAG_HEIGHT };
    }

    function boxesTouch(a, b) {
        return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    }

    // Every site on screen keeps its dot. Its job number is shown on whichever side has room:
    // clear of every other site's dot and of the tags already placed. Sites that are On get
    // first pick, then job number order. Where it is too crowded the dot stands alone until the
    // map is zoomed in (pointing at a dot shows its number).
    function arrangeTags() {
        if (!map || !siteLayer) { return; }

        var size = map.getSize();
        var margin = 120;
        var onScreen = [];
        var i, j, k;

        for (i = 0; i < sites.length; i++) {
            var site = sites[i];
            if (!site.marker || !siteLayer.hasLayer(site.marker)) { continue; }
            var point = map.latLngToContainerPoint(site.marker.getLatLng());
            if (point.x < -margin || point.y < -margin || point.x > size.x + margin || point.y > size.y + margin) { continue; }
            onScreen.push({
                site: site, x: point.x, y: point.y,
                dot: { left: point.x - DOT_RADIUS, top: point.y - DOT_RADIUS, right: point.x + DOT_RADIUS, bottom: point.y + DOT_RADIUS }
            });
        }

        // Sites are already in job number order; this only brings the On ones forward.
        var ordered = [];
        for (i = 0; i < onScreen.length; i++) { if (!onScreen[i].site.isOff) { ordered.push(onScreen[i]); } }
        for (i = 0; i < onScreen.length; i++) { if (onScreen[i].site.isOff) { ordered.push(onScreen[i]); } }

        var placed = [];
        for (i = 0; i < ordered.length; i++) {
            var item = ordered[i];
            var chosen = "";

            for (k = 0; k < TAG_SIDES.length && chosen === ""; k++) {
                var box = tagBox(item.x, item.y, item.site.tagWidth, TAG_SIDES[k]);
                var free = true;
                for (j = 0; j < onScreen.length && free; j++) {
                    if (onScreen[j] !== item && boxesTouch(box, onScreen[j].dot)) { free = false; }
                }
                for (j = 0; j < placed.length && free; j++) {
                    if (boxesTouch(box, placed[j])) { free = false; }
                }
                if (free) {
                    chosen = TAG_SIDES[k];
                    placed.push({ left: box.left - 1, top: box.top - 1, right: box.right + 1, bottom: box.bottom + 1 });
                }
            }

            if (item.site.tagSide !== chosen) {
                if (item.site.tagSide) { item.site.pin.classList.remove(item.site.tagSide); }
                if (chosen) { item.site.pin.classList.add(chosen); }
                item.site.tagSide = chosen;
            }
        }
    }

    function fitToSites() {
        var points = [];
        for (var i = 0; i < sites.length; i++) {
            if (sites[i].marker) { points.push(sites[i].marker.getLatLng()); }
        }
        if (points.length > 0) {
            map.fitBounds(L.latLngBounds(points), { padding: [30, 30] });
        }
    }

    // ---------------------------------------------------------------- sites

    function managerOf(data) {
        var name = textOf(data.cm);
        return name === "" ? UNASSIGNED : name;
    }

    var managerColours = {};    // contracts manager -> colour
    var engineerColours = {};   // engineer -> colour
    var managerInks = {};       // contracts manager -> the ERP's colour for writing on theirs
    var engineerInks = {};      // the same for engineers

    // The red, green and blue of "#rrggbb".
    function partsOf(colour) {
        return [parseInt(colour.substr(1, 2), 16), parseInt(colour.substr(3, 2), 16), parseInt(colour.substr(5, 2), 16)];
    }

    // True for a colour too pale to carry white writing.
    function isPale(colour) {
        var parts = partsOf(colour);
        return (parts[0] * 299 + parts[1] * 587 + parts[2] * 114) / 1000 > 160;
    }

    // True when two colours are close enough to be taken for each other on the map.
    function alike(first, second) {
        var a = partsOf(first);
        var b = partsOf(second);
        return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 90;
    }

    // A darker shade of a colour, for the edge of a pin and its tag.
    function darker(colour) {
        var parts = partsOf(colour);
        var text = "#";
        for (var i = 0; i < 3; i++) {
            var part = Math.round(parts[i] * 0.6).toString(16);
            text += part.length < 2 ? "0" + part : part;
        }
        return text;
    }

    // One of the ERP's colours as it came with the data: { back: "#rrggbb", fore: "#rrggbb" }, or
    // just "#rrggbb". "which" is "back" (the person's colour) or "fore" (the writing on it).
    // Blank if there isn't one or it isn't a colour.
    function givenColour(given, name, which) {
        if (!given || !Object.prototype.hasOwnProperty.call(given, name)) { return ""; }
        var value = given[name];
        if (value && typeof value === "object") { value = value[which]; }
        else if (which !== "back") { value = ""; }
        return typeof value === "string" && HEX_COLOUR.test(value) ? value.toLowerCase() : "";
    }

    // The ERP's colour for the writing on each name's colour, for the names that have both.
    function inksFor(names, given) {
        var inks = {};
        for (var i = 0; i < names.length; i++) {
            if (names[i] === UNASSIGNED || givenColour(given, names[i], "back") === "") { continue; }
            var ink = givenColour(given, names[i], "fore");
            if (ink !== "") { inks[names[i]] = ink; }
        }
        return inks;
    }

    // A colour for each name. "given" is the ERP's own colours; a name without one gets a colour
    // from the list, in name order, leaving out any the ERP's colours could be taken for.
    // Unassigned is always grey.
    function coloursFor(names, given) {
        names.sort(function (a, b) { return a.localeCompare(b); });
        var colours = {};
        var own = [];
        var i;
        for (i = 0; i < names.length; i++) {
            var name = names[i];
            if (name === UNASSIGNED) { continue; }
            var back = givenColour(given, name, "back");
            if (back !== "") {
                colours[name] = back;
                own.push(back);
            }
        }

        var spare = [];
        for (i = 0; i < PALETTE.length; i++) {
            var taken = false;
            for (var j = 0; j < own.length; j++) {
                if (alike(PALETTE[i], own[j])) { taken = true; break; }
            }
            if (!taken) { spare.push(PALETTE[i]); }
        }
        if (spare.length === 0) { spare = PALETTE; }

        var next = 0;
        for (i = 0; i < names.length; i++) {
            if (names[i] === UNASSIGNED || Object.prototype.hasOwnProperty.call(colours, names[i])) { continue; }
            colours[names[i]] = spare[next % spare.length];
            next++;
        }
        colours[UNASSIGNED] = UNASSIGNED_COLOUR;
        return colours;
    }

    // A pin in its colour, edged in a darker shade of it. "ink" is the colour of the writing on
    // the tag. An Off site's tag is white with writing in the pin's colour, or dark writing when
    // that colour is too pale to read on white.
    function paintPin(pin, colour, ink) {
        pin.style.setProperty("--pin", colour);
        pin.style.setProperty("--pin-edge", darker(colour));
        pin.style.setProperty("--pin-text", ink);
        pin.style.setProperty("--pin-ink", isPale(colour) ? DARK_TEXT : colour);
    }

    // Whose colour a site is drawn in: its contracts manager, or its engineer ("Colour by").
    // A site with two engineers takes the first one that is ticked, so unticking one engineer
    // hands the sites they share to the other.
    function colouredBy(site) {
        if (prefs.colourBy === "engineer") {
            var names = engineersOf(site.data);
            for (var i = 0; i < names.length; i++) {
                if (filters.engineers[names[i]]) { return names[i]; }
            }
            return names[0];
        }
        return managerOf(site.data);
    }

    // Sets a site's colour and the colour of the writing on it: the ERP's own for that person,
    // or else white, or dark on a pale colour. True if either has changed.
    function shade(site) {
        var byEngineer = prefs.colourBy === "engineer";
        var name = colouredBy(site);
        var colour = (byEngineer ? engineerColours : managerColours)[name] || UNASSIGNED_COLOUR;
        var ink = (byEngineer ? engineerInks : managerInks)[name] || (isPale(colour) ? DARK_TEXT : "#ffffff");
        if (colour === site.colour && ink === site.ink) { return false; }
        site.colour = colour;
        site.ink = ink;
        return true;
    }

    // Gives every site the colour it should have now (its pin and its outline).
    function paintSites() {
        for (var i = 0; i < sites.length; i++) {
            var site = sites[i];
            if (!shade(site)) { continue; }
            if (site.pin) { paintPin(site.pin, site.colour, site.ink); }
            if (site.outline) { site.outline.setStyle({ color: site.colour, fillColor: site.colour }); }
        }
    }

    // "given" is the ERP's colours as they came with the data: { managers: {...}, engineers: {...} }.
    function addSites(rows, given) {
        if (!given || typeof given !== "object") { given = {}; }

        rows.sort(function (a, b) { return compareJobNumbers(a.job_number, b.job_number); });

        var managers = {};
        var engineers = {};
        var i;
        for (i = 0; i < rows.length; i++) {
            managers[managerOf(rows[i])] = true;
            var named = engineersOf(rows[i]);
            for (var j = 0; j < named.length; j++) { engineers[named[j]] = true; }
        }
        managerColours = coloursFor(Object.keys(managers), given.managers);
        engineerColours = coloursFor(Object.keys(engineers), given.engineers);
        managerInks = inksFor(Object.keys(managers), given.managers);
        engineerInks = inksFor(Object.keys(engineers), given.engineers);

        sites = [];
        for (i = 0; i < rows.length; i++) {
            sites.push(makeSite(rows[i]));
        }
    }

    function makeSite(data) {
        var site = {
            data: data,
            colour: "",
            ink: "",
            marker: null,
            outline: null,
            pin: null,
            tagWidth: 0,
            tagSide: "",
            isOff: textOf(data.status).toLowerCase() === "off",
            searchText: [
                textOf(data.job_number), textOf(data.job_name), textOf(data.postcode), textOf(data.client),
                textOf(data.cm), textOf(data.engineer)
            ].join(" ").toLowerCase()
        };

        shade(site);
        var colour = site.colour;

        var latitude = Number(data.latitude);
        var longitude = Number(data.longitude);
        var placed = data.latitude !== null && data.longitude !== null &&
                     !isNaN(latitude) && !isNaN(longitude) && !(latitude === 0 && longitude === 0);

        if (placed) {
            var pin = make("div", "pin");
            paintPin(pin, colour, site.ink);
            if (site.isOff) { pin.classList.add("off"); }
            pin.title = textOf(data.job_number) + " " + textOf(data.job_name);
            pin.appendChild(make("span", "dot"));
            pin.appendChild(make("span", "tag", textOf(data.job_number)));
            site.pin = pin;
            site.tagWidth = tagWidth(textOf(data.job_number));

            site.marker = L.marker([latitude, longitude], {
                icon: L.divIcon({ className: "site-marker", html: pin, iconSize: [0, 0] }),
                keyboard: true,
                title: pin.title
            });
            site.marker.bindPopup(function () { return buildPopup(site); }, { maxWidth: 360 });
            site.marker.on("click", function () { pickedOnMap(site); });
        }

        var corners = outlineCorners(data.outline);
        if (corners.length >= 3) {
            site.outline = L.polygon(corners, { color: colour, weight: 2, fillColor: colour, fillOpacity: 0.15 });
            site.outline.bindPopup(function () { return buildPopup(site); }, { maxWidth: 360 });
            site.outline.on("click", function () { pickedOnMap(site); });
        }

        return site;
    }

    // An outline is a list of [latitude, longitude] pairs.
    function outlineCorners(outline) {
        var corners = [];
        if (!Array.isArray(outline)) { return corners; }
        for (var i = 0; i < outline.length; i++) {
            var pair = outline[i];
            if (Array.isArray(pair) && pair.length >= 2 && !isNaN(Number(pair[0])) && !isNaN(Number(pair[1]))) {
                corners.push([Number(pair[0]), Number(pair[1])]);
            }
        }
        return corners;
    }

    function buildPopup(site) {
        var data = site.data;
        var box = make("div", "site-popup");

        var heading = make("h3");
        var number = make("span", "number", textOf(data.job_number));
        number.style.background = site.colour;
        number.style.color = site.ink;
        heading.appendChild(number);
        heading.appendChild(document.createTextNode(textOf(data.job_name)));
        box.appendChild(heading);

        var list = make("dl");
        addFact(list, "Postcode", data.postcode);
        addFact(list, "Client", data.client);
        addFact(list, "Division", data.division);
        addFact(list, "Status", data.status);
        addFact(list, "Contracts Manager", managerOf(data));
        addFact(list, "Engineer", textOf(data.engineer) === "" ? UNASSIGNED : data.engineer);
        box.appendChild(list);

        if (textOf(data.location_source).toLowerCase() === "postcode") {
            box.appendChild(make("p", "note", "Placed by its postcode: the job has no location set."));
        }

        var directions = directionsAddress(site);
        if (directions !== "") {
            var link = make("a", "directions", "Directions in Google Maps");
            link.href = directions;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            box.appendChild(link);
        }

        var details = make("details");
        details.appendChild(make("summary", null, "People on this site"));
        var people = make("div", "people");
        details.appendChild(people);
        var asked = false;
        details.addEventListener("toggle", function () {
            if (details.open && !asked) {
                asked = true;
                loadPeople(site, people);
            }
        });
        box.appendChild(details);

        return box;
    }

    // Google Maps, set to give directions to the site from wherever the person is: to the pin,
    // or the middle of the outline, or failing both the postcode. Blank if there is none of those.
    function directionsAddress(site) {
        var destination = "";
        if (site.marker) {
            var place = site.marker.getLatLng();
            destination = place.lat.toFixed(6) + "," + place.lng.toFixed(6);
        } else if (site.outline) {
            var middle = site.outline.getBounds().getCenter();
            destination = middle.lat.toFixed(6) + "," + middle.lng.toFixed(6);
        } else {
            destination = textOf(site.data.postcode);
        }
        if (destination === "") { return ""; }
        return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(destination);
    }

    function addFact(list, label, value) {
        list.appendChild(make("dt", null, label));
        list.appendChild(make("dd", null, textOf(value) === "" ? "-" : textOf(value)));
    }

    // The drill-down: who is on the site today. Asked for only when someone opens it.
    function loadPeople(site, box) {
        box.textContent = "Loading…";

        client.rpc("live_map_people", { link: linkCode, job: site.data.job_id })
            .then(function (result) {
                clear(box);

                if (result.error || !result.data || !result.data.ok) {
                    box.textContent = "The people on this site could not be loaded.";
                    return;
                }

                var people = result.data.people || [];
                if (people.length === 0) {
                    box.textContent = "Nobody is down for this site today.";
                    return;
                }

                var staff = [];
                var labour = [];
                for (var i = 0; i < people.length; i++) {
                    if (textOf(people[i].kind).toLowerCase() === "labour") {
                        labour.push(people[i]);
                    } else {
                        staff.push(people[i]);
                    }
                }

                addPeopleGroup(box, "Staff", staff);
                addPeopleGroup(box, "Labour", labour);
            });
    }

    function addPeopleGroup(box, title, people) {
        if (people.length === 0) { return; }

        box.appendChild(make("h4", null, title + " (" + people.length + ")"));
        var list = make("ul");
        for (var i = 0; i < people.length; i++) {
            var person = people[i];
            var line = make("li");
            line.appendChild(make("span", null, textOf(person.person_name)));

            var extra = textOf(person.job_title);
            if (textOf(person.plant) !== "") {
                extra += (extra === "" ? "" : ", ") + textOf(person.plant);
            }
            if (extra !== "") {
                line.appendChild(make("span", "role", " - " + extra));
            }
            list.appendChild(line);
        }
        box.appendChild(list);
    }

    // ---------------------------------------------------------------- drawn features

    // A feature is GeoJSON: a shape plus properties that say how to draw it.
    //   stroke, stroke-width, stroke-opacity, stroke-dash    the line
    //   fill, fill-opacity                                   the shading
    //   radius-metres                                        on a point: draw a circle this big round it
    //   label, label-colour, label-size                      text shown on the map
    function addFeatures(rows) {
        rows.sort(function (a, b) {
            var orderA = Number(a.sort_order) || 0;
            var orderB = Number(b.sort_order) || 0;
            if (orderA !== orderB) { return orderA - orderB; }
            return Number(a.feature_id) - Number(b.feature_id);
        });

        featureGroups = {};
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var layerName = textOf(row.layer) === "" ? "Other" : textOf(row.layer);
            if (!featureGroups[layerName]) {
                featureGroups[layerName] = L.layerGroup().addTo(map);
            }
            try {
                var drawn = drawFeature(row);
                if (drawn) { featureGroups[layerName].addLayer(drawn); }
            } catch (problem) {
                // One bad shape must not stop the rest of the map.
                if (window.console) { console.warn("Feature " + row.feature_id + " could not be drawn.", problem); }
            }
        }
    }

    function numberOr(value, fallback) {
        var number = Number(value);
        if (value === null || value === undefined || value === "" || isNaN(number)) { return fallback; }
        return number;
    }

    function styleOf(properties) {
        var stroke = textOf(properties["stroke"]) || "#3f5ba9";
        return {
            pane: "features",
            color: stroke,
            weight: numberOr(properties["stroke-width"], 2),
            opacity: numberOr(properties["stroke-opacity"], 1),
            dashArray: textOf(properties["stroke-dash"]) || null,
            fillColor: textOf(properties["fill"]) || stroke,
            fillOpacity: numberOr(properties["fill-opacity"], 0.2)
        };
    }

    function drawFeature(row) {
        var feature = row.feature;
        if (!feature || !feature.geometry) { return null; }

        var properties = feature.properties || {};
        var style = styleOf(properties);
        var name = textOf(row.name);
        var label = textOf(properties["label"]);

        var drawn = L.geoJSON(feature, {
            pane: "features",
            style: function () { return style; },
            pointToLayer: function (point, position) {
                var radius = numberOr(properties["radius-metres"], 0);
                if (radius > 0) {
                    var circleStyle = styleOf(properties);
                    circleStyle.radius = radius;
                    return L.circle(position, circleStyle);
                }
                var dotStyle = styleOf(properties);
                dotStyle.radius = numberOr(properties["marker-size"], 6);
                dotStyle.fillOpacity = numberOr(properties["fill-opacity"], 0.9);
                return L.circleMarker(position, dotStyle);
            }
        });

        if (name !== "") {
            drawn.bindPopup(function () { return make("div", null, name); });
        }

        if (label !== "") {
            drawn.eachLayer(function (shape) {
                // A dot's label sits beside it; any other shape's label sits in its middle.
                var isDot = (shape instanceof L.CircleMarker) && !(shape instanceof L.Circle);
                shape.bindTooltip(function () {
                    var text = make("span", null, label);
                    if (textOf(properties["label-colour"]) !== "") { text.style.color = textOf(properties["label-colour"]); }
                    if (numberOr(properties["label-size"], 0) > 0) { text.style.fontSize = numberOr(properties["label-size"], 12) + "px"; }
                    return text;
                }, { permanent: true, direction: isDot ? "right" : "center", offset: isDot ? [8, 0] : [0, 0], className: "feature-label" });
            });
        }

        return drawn;
    }

    // ---------------------------------------------------------------- the panel

    // How many sites carry each name of a list (a site with two engineers counts for both).
    function countNames(list, onlyThoseLeft) {
        var counts = {};
        for (var i = 0; i < sites.length; i++) {
            if (onlyThoseLeft && !passesFilters(sites[i], list.name)) { continue; }
            var names = list.read(sites[i].data);
            for (var j = 0; j < names.length; j++) {
                counts[names[j]] = (counts[names[j]] || 0) + 1;
            }
        }
        return counts;
    }

    // One tick box in the panel. Gives back its parts so the count can be kept up to date.
    function addCheck(list, label, count, checked, colour, changed) {
        var row = make("label");
        var box = make("input");
        box.type = "checkbox";
        box.checked = checked;
        box.addEventListener("change", function () { changed(box.checked); });
        row.appendChild(box);
        if (colour) {
            var swatch = make("span", "swatch");
            swatch.style.background = colour;
            row.appendChild(swatch);
        }
        row.appendChild(make("span", null, label));
        var countBox = null;
        if (count !== null) {
            countBox = make("span", "count", count);
            row.appendChild(countBox);
        }
        list.appendChild(row);
        return { row: row, box: box, count: countBox };
    }

    function divisionOf(data) {
        return textOf(data.division) === "" ? "No division" : textOf(data.division);
    }

    function statusOf(data) {
        return textOf(data.status) === "" ? "No status" : textOf(data.status);
    }

    // A site's engineers: the names from "First Engineer, Second Engineer", or Unassigned.
    function engineersOf(data) {
        var names = [];
        var parts = textOf(data.engineer).split(",");
        for (var i = 0; i < parts.length; i++) {
            if (parts[i].trim() !== "") { names.push(parts[i].trim()); }
        }
        if (names.length === 0) { names.push(UNASSIGNED); }
        return names;
    }

    // The four lists that narrow the sites. "read" gives a site's names for the list; a site is
    // let through when any one of them is ticked.
    var LISTS = [
        { name: "divisions", box: "divisionList", group: "division", hideEmpty: false, empty: null,
          read: function (data) { return [divisionOf(data)]; } },
        { name: "statuses", box: "statusList", group: "status", hideEmpty: false, empty: null,
          read: function (data) { return [statusOf(data)]; } },
        { name: "managers", box: "managerList", group: "manager", hideEmpty: true, empty: "managerEmpty",
          read: function (data) { return [managerOf(data)]; } },
        { name: "engineers", box: "engineerList", group: "engineer", hideEmpty: true, empty: "engineerEmpty",
          read: engineersOf }
    ];

    function listNamed(name) {
        for (var i = 0; i < LISTS.length; i++) {
            if (LISTS[i].name === name) { return LISTS[i]; }
        }
        return null;
    }

    // The tick boxes of those lists: list -> name -> { row, box, count }.
    var checkRows = { divisions: {}, statuses: {}, managers: {}, engineers: {} };

    function groupOf(name) {
        return document.querySelector('.group[data-group="' + name + '"]');
    }

    // Someone changed a tick box: remember it, then redraw.
    function filtersChanged() {
        savePrefs();
        applyFilters();
    }

    // Fills one list. Names are in order with Unassigned last; a name unticked last time stays unticked.
    function fillList(list, colours) {
        var box = byId(list.box);
        clear(box);
        checkRows[list.name] = {};
        filters[list.name] = {};

        var counts = countNames(list, false);
        var names = Object.keys(counts).sort(function (a, b) {
            if (a === UNASSIGNED) { return 1; }
            if (b === UNASSIGNED) { return -1; }
            return a.localeCompare(b);
        });
        for (var i = 0; i < names.length; i++) {
            (function (name) {
                var shown = prefs.off[list.name].indexOf(name) === -1;
                filters[list.name][name] = shown;
                checkRows[list.name][name] = addCheck(box, name, counts[name], shown, colours ? colours[name] : null, function (checked) {
                    filters[list.name][name] = checked;
                    filtersChanged();
                });
            })(names[i]);
        }
    }

    // Each list follows the others: its counts are the sites left by the other lists and the
    // search box. In the two long lists a name with no sites left is hidden (and comes back,
    // still ticked or not as it was, when the other lists let its sites back in).
    // Gives back true when something in the list is unticked.
    function refreshList(list) {
        var counts = countNames(list, true);
        var names = Object.keys(checkRows[list.name]);
        var anyLeft = false;
        var anyOff = false;
        for (var i = 0; i < names.length; i++) {
            var entry = checkRows[list.name][names[i]];
            var left = counts[names[i]] || 0;
            if (entry.count) { entry.count.textContent = String(left); }
            entry.row.hidden = list.hideEmpty && left === 0;
            if (left === 0) { entry.row.classList.add("none-left"); } else { entry.row.classList.remove("none-left"); }
            if (left > 0) { anyLeft = true; }
            if (!filters[list.name][names[i]]) { anyOff = true; }
        }
        if (list.empty) { byId(list.empty).hidden = anyLeft; }

        // Marks the heading, so a folded-away section still says it is holding sites back.
        var group = groupOf(list.group);
        if (group) {
            if (anyOff) { group.classList.add("filtered"); } else { group.classList.remove("filtered"); }
        }
        return anyOff;
    }

    function refreshLists() {
        var anyOff = false;
        for (var i = 0; i < LISTS.length; i++) {
            if (refreshList(LISTS[i])) { anyOff = true; }
        }
        byId("resetButton").hidden = !anyOff;
    }

    function buildPanel() {
        var i;

        // Contracts managers and engineers carry their colours; only the list the sites are
        // coloured by shows them (showColourBy).
        for (i = 0; i < LISTS.length; i++) {
            var colours = null;
            if (LISTS[i].name === "managers") { colours = managerColours; }
            if (LISTS[i].name === "engineers") { colours = engineerColours; }
            fillList(LISTS[i], colours);
        }
        showColourBy();

        // Layers: the site outlines, then each group of drawn features.
        var layerList = byId("layerList");
        clear(layerList);
        var outlineCount = 0;
        for (i = 0; i < sites.length; i++) {
            if (sites[i].outline) { outlineCount++; }
        }
        filters.outlines = !prefs.outlinesOff;
        addCheck(layerList, "Site outlines", outlineCount, filters.outlines, null, function (checked) {
            filters.outlines = checked;
            filtersChanged();
        });
        layerShown = {};
        var layerNames = Object.keys(featureGroups).sort(function (a, b) { return a.localeCompare(b); });
        for (i = 0; i < layerNames.length; i++) {
            (function (name) {
                layerShown[name] = prefs.layersOff.indexOf(name) === -1;
                if (!layerShown[name]) { map.removeLayer(featureGroups[name]); }
                addCheck(layerList, name, featureGroups[name].getLayers().length, layerShown[name], null, function (checked) {
                    layerShown[name] = checked;
                    if (checked) {
                        featureGroups[name].addTo(map);
                    } else {
                        map.removeLayer(featureGroups[name]);
                    }
                    savePrefs();
                });
            })(layerNames[i]);
        }

        // Sites that have no location and no postcode that could be found.
        var unplaced = [];
        for (i = 0; i < sites.length; i++) {
            if (!sites[i].marker) { unplaced.push(sites[i]); }
        }
        var unplacedSection = byId("unplacedSection");
        var unplacedList = byId("unplacedList");
        clear(unplacedList);
        if (unplaced.length === 0) {
            unplacedSection.hidden = true;
        } else {
            unplacedSection.hidden = false;
            byId("unplacedSummary").textContent = "Not on the map: no location (" + unplaced.length + ")";
            for (i = 0; i < unplaced.length; i++) {
                unplacedList.appendChild(make("li", null, textOf(unplaced[i].data.job_number) + " " + textOf(unplaced[i].data.job_name)));
            }
        }
    }

    // All or None for one list.
    function setAll(listName, checked) {
        var names = Object.keys(filters[listName]);
        for (var i = 0; i < names.length; i++) {
            filters[listName][names[i]] = checked;
            if (checkRows[listName][names[i]]) { checkRows[listName][names[i]].box.checked = checked; }
        }
    }

    // "Show all sites again": every name in every list ticked.
    function showEverything() {
        for (var i = 0; i < LISTS.length; i++) {
            setAll(LISTS[i].name, true);
        }
        filtersChanged();
    }

    // "Colour by": ticks the right choice and shows the colours beside that list's names.
    function showColourBy() {
        var radios = document.querySelectorAll('input[name="colourBy"]');
        for (var i = 0; i < radios.length; i++) {
            radios[i].checked = radios[i].value === prefs.colourBy;
        }
        var lists = { manager: groupOf("manager"), engineer: groupOf("engineer") };
        var names = Object.keys(lists);
        for (var j = 0; j < names.length; j++) {
            if (!lists[names[j]]) { continue; }
            if (names[j] === prefs.colourBy) {
                lists[names[j]].classList.add("colouring");
            } else {
                lists[names[j]].classList.remove("colouring");
            }
        }
    }

    function setColourBy(value) {
        prefs.colourBy = value === "engineer" ? "engineer" : "manager";
        showColourBy();
        savePrefs();
        paintSites();
    }

    // A click on a section's heading folds it away, or brings it back.
    function setGroup(group, open) {
        if (open) { group.classList.remove("collapsed"); } else { group.classList.add("collapsed"); }
        var toggle = group.querySelector(".group-toggle");
        if (toggle) { toggle.setAttribute("aria-expanded", open ? "true" : "false"); }
    }

    // ---------------------------------------------------------------- filtering and search

    // True when the site is let through. "except" names one list to leave out of the test, which
    // is how that list's own counts are worked out.
    function passesFilters(site, except) {
        for (var i = 0; i < LISTS.length; i++) {
            if (LISTS[i].name === except) { continue; }
            var names = LISTS[i].read(site.data);
            var chosen = filters[LISTS[i].name];
            var anyTicked = false;
            for (var j = 0; j < names.length && !anyTicked; j++) {
                if (chosen[names[j]]) { anyTicked = true; }
            }
            if (!anyTicked) { return false; }
        }
        if (filters.text !== "" && site.searchText.indexOf(filters.text) === -1) { return false; }
        return true;
    }

    function applyFilters() {
        if (!map) { return; }

        paintSites();

        var found = [];
        for (var i = 0; i < sites.length; i++) {
            var site = sites[i];
            var shown = passesFilters(site);

            if (site.marker) {
                if (shown && !siteLayer.hasLayer(site.marker)) { siteLayer.addLayer(site.marker); }
                if (!shown && siteLayer.hasLayer(site.marker)) { siteLayer.removeLayer(site.marker); }
            }
            if (site.outline) {
                var outlineShown = shown && filters.outlines;
                if (outlineShown && !outlineLayer.hasLayer(site.outline)) { outlineLayer.addLayer(site.outline); }
                if (!outlineShown && outlineLayer.hasLayer(site.outline)) { outlineLayer.removeLayer(site.outline); }
            }
            if (shown) { found.push(site); }
        }

        refreshLists();
        arrangeTags();
        showResults(found);
    }

    // With something typed in the search box, list the matching sites to jump to.
    function showResults(found) {
        var list = byId("searchResults");
        clear(list);

        if (filters.text === "") {
            list.hidden = true;
            return;
        }
        list.hidden = false;

        if (found.length === 0) {
            list.appendChild(make("li", "none", "No sites match."));
            return;
        }

        var shownCount = Math.min(found.length, MAX_RESULTS);
        for (var i = 0; i < shownCount; i++) {
            (function (site) {
                var item = make("li");
                var button = make("button", null, textOf(site.data.job_number) + "  " + textOf(site.data.job_name));
                button.type = "button";
                button.addEventListener("click", function () { goToSite(site); });
                item.appendChild(button);
                list.appendChild(item);
            })(found[i]);
        }
        if (found.length > shownCount) {
            list.appendChild(make("li", "none", (found.length - shownCount) + " more: type more to narrow it down."));
        }
    }

    function goToSite(site) {
        if (site.marker) {
            map.setView(site.marker.getLatLng(), Math.max(map.getZoom(), 15));
            site.marker.openPopup();
        } else if (site.outline) {
            map.fitBounds(site.outline.getBounds());
            site.outline.openPopup();
        } else {
            setStatus(textOf(site.data.job_number) + " has no location, so it is not on the map.");
            window.setTimeout(function () { setStatus(""); }, 4000);
        }
        if (window.matchMedia("(max-width: 700px)").matches) { setPanel(false); }
    }

    function setPanel(open) {
        var app = byId("app");
        if (open) {
            app.classList.remove("panel-closed");
        } else {
            app.classList.add("panel-closed");
        }
        byId("panelButton").setAttribute("aria-expanded", open ? "true" : "false");
        fitSheet();
        if (map) { map.invalidateSize(); }
    }

    // ---------------------------------------------------------------- route planner

    // Route planner mode: the panel becomes the list of the sites picked on the map, 10 at most
    // (as many as Google Maps takes in one go). "Plan route" asks the map's database for the
    // driving time between every pair of them, works out the quickest order here, then asks for
    // that route along the roads. The database asks a routing service (Mapbox), which is sent
    // the places and nothing about what they are. The order can then be opened in Google Maps
    // to drive it.
    var MAX_STOPS = 10;
    var routeMode = false;
    var stops = [];             // the sites picked, in the order they will be visited
    var routeLayer = null;      // the planned route's line, and its start when that is the person's location
    var planned = null;         // { metres, seconds } once planned (metres can be unknown); nothing again when the list changes
    var planning = false;
    var hereButton = null;      // the "show where I am" button on the map
    var hereLayer = null;       // the dot and ring that show where the person is
    var finding = false;        // true while the device is being asked where it is
    var statusTimer = 0;

    // A message that goes away by itself.
    function sayBriefly(message) {
        window.clearTimeout(statusTimer);
        setStatus(message);
        statusTimer = window.setTimeout(function () { setStatus(""); }, 4500);
    }

    function placeOf(site) {
        if (site.marker) { return site.marker.getLatLng(); }
        if (site.outline) { return site.outline.getBounds().getCenter(); }
        return null;
    }

    function placeText(place) {
        return place.lat.toFixed(6) + "," + place.lng.toFixed(6);
    }

    function setRouteMode(on) {
        routeMode = on;
        var app = byId("app");
        if (on) { app.classList.add("routing"); } else { app.classList.remove("routing"); }

        var button = byId("routeButton");
        button.textContent = on ? "Close planner" : "Route planner";
        button.setAttribute("aria-pressed", on ? "true" : "false");

        if (map) {
            map.closePopup();
            if (on && !map.hasLayer(routeLayer)) { map.addLayer(routeLayer); }
            if (!on && map.hasLayer(routeLayer)) { map.removeLayer(routeLayer); }
        }
        showStops();

        // On a phone the planner is a sheet along the bottom with the map above it. Leaving the
        // planner there puts the panel away, as the filters would cover the map.
        setPanel(on || !isPhone());
    }

    function isPhone() {
        return window.matchMedia("(max-width: 700px)").matches;
    }

    // On a phone the map stops where the route planner's sheet starts. The sheet is as tall as
    // what is in it, so this is set again whenever that changes.
    function fitSheet() {
        var app = byId("app");
        var height = routeMode && isPhone() ? byId("panel").offsetHeight : 0;
        var value = height + "px";
        if (app.style.getPropertyValue("--sheet") === value) { return; }
        app.style.setProperty("--sheet", value);
        if (map) { map.invalidateSize(); }
    }

    // A site (its pin or its outline) was clicked. In route planner mode that puts it on the
    // route, or takes it off, in place of opening its pop-up.
    function pickedOnMap(site) {
        if (!routeMode) { return; }
        map.closePopup();
        toggleStop(site);
    }

    function toggleStop(site) {
        var number = textOf(site.data.job_number);
        var at = stops.indexOf(site);
        var message = "";

        if (at !== -1) {
            stops.splice(at, 1);
            message = number + " taken off the route.";
        } else if (!placeOf(site)) {
            sayBriefly(number + " has no location, so it can't go on a route.");
            return;
        } else if (stops.length >= MAX_STOPS) {
            sayBriefly("A route can have " + MAX_STOPS + " sites at most.");
            return;
        } else {
            stops.push(site);
            message = number + " added: " + stops.length + " of " + MAX_STOPS + ".";
        }

        stopsChanged();
        // With the panel put away (a phone) the list can't be seen, so say what happened.
        if (byId("app").classList.contains("panel-closed")) { sayBriefly(message); }
    }

    // The list is no longer the one that was planned: the line and the totals go.
    function stopsChanged() {
        planned = null;
        if (routeLayer) { routeLayer.clearLayers(); }
        showStops();
    }

    function moveStop(from, to) {
        if (to < 0 || to >= stops.length || to === from) { return; }
        var moved = stops.splice(from, 1)[0];
        stops.splice(to, 0, moved);
        stopsChanged();
    }

    // Shows the route as it stands: the numbers on the pins, the list, and what the buttons do.
    function showStops() {
        var i;
        for (i = 0; i < sites.length; i++) {
            var pin = sites[i].pin;
            if (!pin) { continue; }
            var old = pin.querySelector(".stop-no");
            if (old) { pin.removeChild(old); }
            // A site on the route sits in front of the pins around it.
            var lift = routeMode && stops.indexOf(sites[i]) !== -1 ? 100000 : 0;
            if (sites[i].marker.options.zIndexOffset !== lift) { sites[i].marker.setZIndexOffset(lift); }
        }

        var list = byId("routeList");
        clear(list);

        for (i = 0; i < stops.length; i++) {
            var site = stops[i];
            var number = textOf(site.data.job_number);

            if (routeMode && site.pin) {
                site.pin.appendChild(make("span", "stop-no", i + 1));
            }

            var row = make("li", "route-stop");

            var handle = make("button", "route-handle", "\u2261");
            handle.type = "button";
            handle.title = "Drag to move";
            handle.setAttribute("aria-label", "Move " + number + ": drag, or use the up and down arrow keys");
            row.appendChild(handle);

            row.appendChild(make("span", "route-no", i + 1));

            var words = make("span", "route-name");
            words.appendChild(make("strong", null, number));
            words.appendChild(document.createTextNode(" " + textOf(site.data.job_name)));
            words.title = number + " " + textOf(site.data.job_name);
            row.appendChild(words);

            var remove = make("button", "route-remove", "\u00d7");
            remove.type = "button";
            remove.title = "Take off the route";
            remove.setAttribute("aria-label", "Take " + number + " off the route");
            row.appendChild(remove);

            wireStop(row, handle, remove, site, i);
            list.appendChild(row);
        }

        var fromHere = byId("routeFromHere").checked;
        byId("routeHint").hidden = stops.length > 0;
        byId("routeStartNote").textContent = fromHere
            ? "The route starts where you are."
            : "The route starts at the first site in the list. Drag a site to the top to start there.";

        var plan = byId("routePlan");
        plan.disabled = planning || stops.length + (fromHere ? 1 : 0) < 2;
        plan.textContent = planning ? "Planning\u2026" : "Plan route";
        byId("routeClear").disabled = stops.length === 0;

        var summary = byId("routeSummary");
        summary.hidden = !planned;
        if (planned) {
            summary.textContent = "Quickest order: " + (planned.metres >= 0 ? milesText(planned.metres) + ", " : "") +
                                  "about " + timeText(planned.seconds) + " of driving.";
        }

        byId("routeOpen").hidden = stops.length === 0;
        if (stops.length > 0) {
            byId("routeGoogle").href = googleRoute(fromHere);
            byId("routeApple").href = appleRoute(fromHere);
        }

        fitSheet();
    }

    function wireStop(row, handle, remove, site, index) {
        remove.addEventListener("click", function () { toggleStop(site); });

        handle.addEventListener("keydown", function (event) {
            var to = event.key === "ArrowUp" ? index - 1 : (event.key === "ArrowDown" ? index + 1 : -1);
            if (to < 0 || to >= stops.length) { return; }
            event.preventDefault();
            moveStop(index, to);
            var handles = byId("routeList").querySelectorAll(".route-handle");
            if (handles[to]) { handles[to].focus(); }
        });

        // Dragging by the handle, with a mouse or a finger. Nothing moves until it is let go: a
        // line shows where the site will land.
        handle.addEventListener("pointerdown", function (down) {
            if (down.button > 0) { return; }
            down.preventDefault();
            var list = byId("routeList");
            var target = index;
            try { handle.setPointerCapture(down.pointerId); } catch (problem) { /* it still works under the pointer */ }
            row.classList.add("dragging");

            function mark(to) {
                var rows = list.children;
                for (var i = 0; i < rows.length; i++) { rows[i].classList.remove("drop-before"); }
                list.classList.remove("drop-end");
                if (to === null) { return; }
                if (to >= rows.length) { list.classList.add("drop-end"); } else { rows[to].classList.add("drop-before"); }
            }

            function moved(event) {
                var rows = list.children;
                var before = rows.length;
                for (var i = 0; i < rows.length; i++) {
                    var box = rows[i].getBoundingClientRect();
                    if (event.clientY < box.top + box.height / 2) { before = i; break; }
                }
                // "before" counts the dragged row too; landing just above or below itself is no move.
                target = before > index ? before - 1 : before;
                mark(target === index ? null : before);
            }

            function finished(event) {
                handle.removeEventListener("pointermove", moved);
                handle.removeEventListener("pointerup", finished);
                handle.removeEventListener("pointercancel", finished);
                row.classList.remove("dragging");
                mark(null);
                if (event.type === "pointerup") { moveStop(index, target); }
            }

            handle.addEventListener("pointermove", moved);
            handle.addEventListener("pointerup", finished);
            handle.addEventListener("pointercancel", finished);
        });
    }

    function milesText(metres) {
        var miles = metres / 1609.344;
        if (!(miles >= 0)) { return "distance unknown"; }
        return (miles < 10 ? miles.toFixed(1) : String(Math.round(miles))) + " miles";
    }

    function timeText(seconds) {
        var minutes = Math.round(seconds / 60);
        if (!(minutes >= 0)) { return "an unknown time"; }
        if (minutes < 60) { return minutes + " min"; }
        var hours = Math.floor(minutes / 60);
        var rest = minutes % 60;
        return hours + " hr" + (rest > 0 ? " " + rest + " min" : "");
    }

    // Google Maps set to drive the list in its order. With no start given Google starts from
    // where the person is; otherwise the first site is the start. It takes 9 stops between the
    // start and the end, which 10 sites never need.
    function googleRoute(fromHere) {
        var places = [];
        for (var i = 0; i < stops.length; i++) { places.push(placeText(placeOf(stops[i]))); }

        var address = "https://www.google.com/maps/dir/?api=1&travelmode=driving";
        if (!fromHere && places.length > 1) { address += "&origin=" + encodeURIComponent(places.shift()); }
        address += "&destination=" + encodeURIComponent(places.pop());
        if (places.length > 0) { address += "&waypoints=" + encodeURIComponent(places.join("|")); }
        return address;
    }

    // The same route as a link for Apple Maps. No start given means Apple Maps starts from
    // where the person is.
    function appleRoute(fromHere) {
        var places = [];
        for (var i = 0; i < stops.length; i++) { places.push(placeText(placeOf(stops[i]))); }

        var address = "https://maps.apple.com/directions?mode=driving";
        if (!fromHere && places.length > 1) { address += "&source=" + places.shift(); }
        var end = places.pop();
        for (var j = 0; j < places.length; j++) { address += "&waypoint=" + places[j]; }
        return address + "&destination=" + end;
    }

    // Where the person is, as [latitude, longitude]; nothing if it can't be had or they say no.
    // Shows where the person is: a blue dot, with a ring as wide as the reading is unsure, and
    // the map moved to it. The reading stays on this device; it is not sent anywhere.
    function showWhereIAm() {
        if (finding) { return; }
        if (!window.navigator.geolocation) {
            sayBriefly("This device can't give its location.");
            return;
        }

        finding = true;
        hereButton.classList.add("busy");

        window.navigator.geolocation.getCurrentPosition(
            function (position) {
                finding = false;
                hereButton.classList.remove("busy");
                hereButton.classList.add("found");

                var place = L.latLng(position.coords.latitude, position.coords.longitude);
                var unsure = Number(position.coords.accuracy);
                if (!(unsure > 0)) { unsure = 0; }

                hereLayer.clearLayers();
                if (unsure > 0) {
                    L.circle(place, { pane: "here", radius: unsure, color: "#0b6bcb", weight: 1, opacity: 0.6, fillColor: "#0b6bcb", fillOpacity: 0.12, interactive: false })
                        .addTo(hereLayer);
                }
                L.circleMarker(place, { pane: "here", radius: 8, color: "#ffffff", weight: 3, fillColor: "#0b6bcb", fillOpacity: 1, interactive: false })
                    .addTo(hereLayer);

                // Close in, but never so close that the ring doesn't fit.
                map.fitBounds(place.toBounds(Math.max(unsure * 2.4, 800)), { maxZoom: 16 });
            },
            function (problem) {
                finding = false;
                hereButton.classList.remove("busy");
                sayBriefly(problem && problem.code === 1
                    ? "Location is switched off for this page. Allow it in your browser's settings, then try again."
                    : "Your location could not be read. Try again in a moment.");
            },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
    }

    function whereAmI() {
        return new Promise(function (resolve) {
            if (!window.navigator.geolocation) { resolve(null); return; }
            window.navigator.geolocation.getCurrentPosition(
                function (position) { resolve([position.coords.latitude, position.coords.longitude]); },
                function () { resolve(null); },
                { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
        });
    }

    // A route's line as the routing service sends it (an "encoded polyline"), as places.
    // "scale" is how finely it was written: 100000 as a rule, 1000000 from some services.
    function decodeLine(text, scale) {
        var places = [];
        var at = 0, latitude = 0, longitude = 0;
        function next() {
            var result = 0, shift = 0, piece;
            do {
                piece = text.charCodeAt(at++) - 63;
                result |= (piece & 31) << shift;
                shift += 5;
            } while (piece >= 32 && at < text.length);
            return (result & 1) ? ~(result >> 1) : (result >> 1);
        }
        while (at < text.length) {
            latitude += next();
            if (at >= text.length) { break; }
            longitude += next();
            places.push([latitude / scale, longitude / scale]);
        }
        return places;
    }

    // True when a place from the line is within a few miles of where it should be.
    function nearby(place, wanted) {
        return !!place && !!wanted && Math.abs(place[0] - wanted.lat) < 0.1 && Math.abs(place[1] - wanted.lng) < 0.1;
    }

    function drawRoute(line, here) {
        routeLayer.clearLayers();

        // The line should begin at the start of the route. If it is nowhere near, it was
        // written at the finer scale; if it still is, it is left off rather than drawn wrong.
        var first = here ? L.latLng(here) : placeOf(stops[0]);
        var places = [];
        if (typeof line === "string" && line !== "") {
            places = decodeLine(line, 100000);
            if (!nearby(places[0], first)) { places = decodeLine(line, 1000000); }
            if (!nearby(places[0], first)) { places = []; }
        }
        if (places.length > 1) {
            L.polyline(places, { pane: "route", color: "#ffffff", weight: 8, opacity: 0.9, interactive: false }).addTo(routeLayer);
            L.polyline(places, {
                pane: "route", color: "#0b6bcb", weight: 4, opacity: 0.95, interactive: false,
                attribution: "Route &copy; Mapbox"
            }).addTo(routeLayer);
        }
        if (here) {
            L.circleMarker(here, { pane: "route", radius: 8, color: "#ffffff", weight: 3, fillColor: "#0b6bcb", fillOpacity: 1, interactive: false })
                .addTo(routeLayer);
        }

        var bounds = L.latLngBounds(places);
        for (var i = 0; i < stops.length; i++) { bounds.extend(placeOf(stops[i])); }
        if (here) { bounds.extend(here); }
        if (bounds.isValid()) { map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 }); }
    }

    // The quickest order to visit every place once, starting at the first and ending wherever
    // that turns out to be. "times[a][b]" is the drive from place a to place b in seconds (not a
    // number where there is no way by road). Gives { order, seconds }: the places' numbers in
    // the order to visit them, starting with 0, and the whole drive. Nothing if some place
    // can't be reached. It weighs up every possible order (the Held-Karp method), which takes
    // no time for the 11 places a route can have.
    function quickestOrder(times) {
        var count = times.length;
        if (count < 2) { return { order: [0], seconds: 0 }; }

        function drive(a, b) {
            var value = times[a] ? times[a][b] : null;
            return typeof value === "number" && value >= 0 ? value : Infinity;
        }

        // Places 1 onwards are numbered from 0 here; a "set" of them is a number with one bit each.
        var others = count - 1;
        var all = (1 << others) - 1;
        var best = [];      // best[set][last]: the least time to leave the start, visit just that set, and end at "last"
        var came = [];      // came[set][last]: the place before "last" on that quickest way (-1: the start)
        var set, last, previous;

        for (set = 1; set <= all; set++) {
            best[set] = [];
            came[set] = [];
            for (last = 0; last < others; last++) {
                if (!(set & (1 << last))) { continue; }
                var rest = set & ~(1 << last);
                if (rest === 0) {
                    best[set][last] = drive(0, last + 1);
                    came[set][last] = -1;
                    continue;
                }
                var least = Infinity;
                var via = -1;
                for (previous = 0; previous < others; previous++) {
                    if (!(rest & (1 << previous))) { continue; }
                    var time = best[rest][previous] + drive(previous + 1, last + 1);
                    if (time < least) { least = time; via = previous; }
                }
                best[set][last] = least;
                came[set][last] = via;
            }
        }

        var end = -1;
        var total = Infinity;
        for (last = 0; last < others; last++) {
            if (best[all][last] < total) { total = best[all][last]; end = last; }
        }
        if (end === -1) { return null; }

        var order = [];
        set = all;
        last = end;
        while (last !== -1) {
            order.unshift(last + 1);
            previous = came[set][last];
            set = set & ~(1 << last);
            last = previous;
        }
        order.unshift(0);
        return { order: order, seconds: total };
    }

    // Asks the map's database one of the route planner's questions. Gives its answer, or
    // { ok: false, problem: "..." } in words for the person if it couldn't be asked.
    async function askRoute(name, places) {
        var result;
        try {
            result = await client.rpc(name, { link: linkCode, places: places });
        } catch (problem) {
            result = { error: problem };
        }
        if (result.error || !result.data) {
            // Not there at all: the route planner's set-up script hasn't been run.
            var missing = result.error && (result.error.code === "PGRST202" || result.error.code === "42883");
            return { ok: false, problem: missing ? "The route planner has not been set up yet." : "The route could not be planned. Try again in a moment." };
        }
        if (!result.data.ok) {
            return { ok: false, problem: textOf(result.data.problem) || "The route could not be planned. Try again in a moment." };
        }
        return result.data;
    }

    // True when "times" is a square table with a row and a column for each of "count" places.
    function isTimes(times, count) {
        if (!Array.isArray(times) || times.length !== count) { return false; }
        for (var i = 0; i < count; i++) {
            if (!Array.isArray(times[i]) || times[i].length !== count) { return false; }
        }
        return true;
    }

    async function planRoute() {
        if (planning) { return; }
        var picked = stops.slice();
        var fromHere = byId("routeFromHere").checked;

        planning = true;
        showStops();
        window.clearTimeout(statusTimer);
        setStatus("Finding the quickest route\u2026");

        var here = null;
        var note = "";
        if (fromHere) {
            here = await whereAmI();
            if (!here) { note = "Your location could not be read, so the route starts at the first site."; }
        }

        // The places, start first: where the person is, or else the first site in the list.
        var places = here ? [[Number(here[0].toFixed(6)), Number(here[1].toFixed(6))]] : [];
        for (var i = 0; i < picked.length; i++) {
            var place = placeOf(picked[i]);
            places.push([Number(place.lat.toFixed(6)), Number(place.lng.toFixed(6))]);
        }

        var problem = "";
        var found = null;       // { order, seconds }
        var line = null;        // the route along the roads, if it could be had

        if (places.length < 2) {
            problem = note || "Pick at least two sites to plan a route.";
        } else {
            var times = await askRoute("live_map_route_times", places);
            if (!times.ok) {
                problem = times.problem;
            } else if (!isTimes(times.durations, places.length)) {
                problem = "The route could not be planned. Try again in a moment.";
            } else {
                found = quickestOrder(times.durations);
                if (!found) { problem = "No driving route could be found between those sites."; }
            }
        }

        if (found) {
            var inOrder = [];
            for (var k = 0; k < found.order.length; k++) { inOrder.push(places[found.order[k]]); }
            line = await askRoute("live_map_route_line", inOrder);
        }

        planning = false;
        setStatus("");

        // The list was changed while this was being worked out: it no longer applies.
        var same = picked.length === stops.length;
        for (var j = 0; same && j < picked.length; j++) { same = picked[j] === stops[j]; }
        if (!same) { showStops(); return; }

        if (!found) {
            showStops();
            sayBriefly(problem);
            return;
        }

        // The places are the start and then the sites when the start is the person's location;
        // otherwise they are just the sites, the first of them being the start.
        var ordered = [];
        for (var n = 0; n < found.order.length; n++) {
            var at = here ? found.order[n] - 1 : found.order[n];
            if (at >= 0) { ordered.push(picked[at]); }
        }
        stops = ordered;

        if (line.ok) {
            planned = { metres: Number(line.distance), seconds: Number(line.duration) };
            showStops();        // first, so a phone's sheet is its new height before the map is moved to fit the route
            drawRoute(line.line, here);
        } else {
            // The order is right; only the line along the roads couldn't be had.
            planned = { metres: NaN, seconds: found.seconds };
            showStops();
            drawRoute("", here);
            if (!note) { note = "The order is worked out, but the route could not be drawn on the map."; }
        }
        showStops();
        if (note) { sayBriefly(note); }
    }

    function wireRoutePlanner() {
        byId("routeButton").addEventListener("click", function () { setRouteMode(!routeMode); });
        window.addEventListener("resize", fitSheet);
        byId("routePlan").addEventListener("click", planRoute);
        byId("routeClear").addEventListener("click", function () {
            stops = [];
            stopsChanged();
        });

        var fromHere = byId("routeFromHere");
        fromHere.checked = prefs.routeFromHere;
        fromHere.addEventListener("change", function () {
            prefs.routeFromHere = fromHere.checked;
            savePrefs();
            stopsChanged();
        });
        showStops();
    }

    // ---------------------------------------------------------------- starting up

    function start() {
        var config = window.LIVE_MAP_CONFIG || {};

        if (!window.supabase || !window.L) {
            showSignIn("The map could not load its files. Refresh the page to try again.", "", false);
            return;
        }
        if (!textOf(config.supabaseUrl) || !textOf(config.supabaseKey)) {
            showSignIn("The map has not been connected to its data yet.", "", false);
            return;
        }

        // Nobody signs in to an account: the link's code is all there is.
        client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });

        loadPrefs();

        byId("managersAll").addEventListener("click", function () { setAll("managers", true); filtersChanged(); });
        byId("managersNone").addEventListener("click", function () { setAll("managers", false); filtersChanged(); });
        byId("engineersAll").addEventListener("click", function () { setAll("engineers", true); filtersChanged(); });
        byId("engineersNone").addEventListener("click", function () { setAll("engineers", false); filtersChanged(); });
        byId("resetButton").addEventListener("click", showEverything);

        var colourChoices = document.querySelectorAll('input[name="colourBy"]');
        for (var c = 0; c < colourChoices.length; c++) {
            colourChoices[c].addEventListener("change", function () {
                if (this.checked) { setColourBy(this.value); }
            });
        }
        showColourBy();

        var groups = document.querySelectorAll(".group");
        for (var g = 0; g < groups.length; g++) {
            (function (group) {
                setGroup(group, prefs.collapsed.indexOf(group.getAttribute("data-group")) === -1);
                group.querySelector(".group-toggle").addEventListener("click", function () {
                    setGroup(group, group.classList.contains("collapsed"));
                    savePrefs();
                });
            })(groups[g]);
        }
        byId("panelButton").addEventListener("click", function () {
            setPanel(byId("app").classList.contains("panel-closed"));
        });
        wireRoutePlanner();
        byId("searchBox").addEventListener("input", function () {
            filters.text = byId("searchBox").value.trim().toLowerCase();
            applyFilters();
        });

        if (window.matchMedia("(max-width: 700px)").matches) { setPanel(false); }

        // A code on the address wins over one kept from an earlier visit.
        linkCode = codeFromAddress() || savedCode();
        if (!linkCode) {
            showSignIn();
            return;
        }
        keepCode(linkCode);
        showApp();
        loadMap();

        document.addEventListener("visibilitychange", refreshIfStale);
    }

    start();
})();
