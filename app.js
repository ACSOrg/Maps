// Live Site Map.
// Shows nothing unless it is opened from the map's link. The link ends in a code; the map's
// database checks it, never this page, and every piece of data is read with it. Text from the
// data is always put on the page as text (never as HTML).
(function () {
    "use strict";

    // One colour per contracts manager, given out in name order.
    var PALETTE = [
        "#d32f2f", "#1976d2", "#388e3c", "#f57c00", "#7b1fa2", "#00838f", "#c2185b", "#5d4037",
        "#303f9f", "#689f38", "#e64a19", "#0097a7", "#512da8", "#827717", "#455a64", "#ad1457",
        "#00796b", "#ef6c00", "#283593", "#558b2f", "#6d4c41", "#4527a0", "#0277bd", "#9e9d24"
    ];
    var UNASSIGNED = "Unassigned";
    var UNASSIGNED_COLOUR = "#757575";

    // A pin is a dot on the site with its job number on a tag beside it. These match style.css.
    var DOT_RADIUS = 8;
    var TAG_GAP = 3;
    var TAG_HEIGHT = 18;
    var TAG_PADDING = 12;       // left and right padding plus the border
    var TAG_SIDES = ["tag-right", "tag-left", "tag-top", "tag-bottom"];
    var MAX_RESULTS = 30;
    var LINK_KEY = "liveSiteMap.link";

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
    // address works here afterwards, and it is taken out of the address bar so a screenshot or
    // a shared screen doesn't give it away.
    function codeFromAddress() {
        var code = textOf(window.location.hash).replace(/^#/, "");
        if (!code) { return ""; }

        if (window.history && window.history.replaceState) {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
        return /^[0-9a-fA-F-]{32,36}$/.test(code) ? code : "";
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
            showSignIn("This link no longer works. Ask the IT department for the new one.", "");
            return;
        }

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
        addSites(siteRows);
        buildPanel();
        applyFilters();
        fitToSites();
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

    function buildMap() {
        if (map) { return; }

        map = L.map("map", { zoomControl: true }).setView([56.0, -3.9], 8);

        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
            maxZoom: 19,
            attribution: "&copy; OpenStreetMap contributors"
        }).addTo(map);

        // Drawn features (circles and the like) sit under the sites, so a site can always be clicked.
        map.createPane("features");
        map.getPane("features").style.zIndex = 350;

        outlineLayer = L.layerGroup().addTo(map);
        siteLayer = L.layerGroup().addTo(map);

        map.on("zoomend moveend resize", arrangeTags);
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

    function addSites(rows) {
        rows.sort(function (a, b) { return compareJobNumbers(a.job_number, b.job_number); });

        // Colours by manager, in name order.
        var names = [];
        var seen = {};
        var i;
        for (i = 0; i < rows.length; i++) {
            var manager = managerOf(rows[i]);
            if (!seen[manager]) {
                seen[manager] = true;
                if (manager !== UNASSIGNED) { names.push(manager); }
            }
        }
        names.sort(function (a, b) { return a.localeCompare(b); });
        var colours = {};
        for (i = 0; i < names.length; i++) {
            colours[names[i]] = PALETTE[i % PALETTE.length];
        }
        colours[UNASSIGNED] = UNASSIGNED_COLOUR;

        sites = [];
        for (i = 0; i < rows.length; i++) {
            sites.push(makeSite(rows[i], colours[managerOf(rows[i])]));
        }
    }

    function makeSite(data, colour) {
        var site = {
            data: data,
            colour: colour,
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

        var latitude = Number(data.latitude);
        var longitude = Number(data.longitude);
        var placed = data.latitude !== null && data.longitude !== null &&
                     !isNaN(latitude) && !isNaN(longitude) && !(latitude === 0 && longitude === 0);

        if (placed) {
            var pin = make("div", "pin");
            pin.style.setProperty("--pin", colour);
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
        }

        var corners = outlineCorners(data.outline);
        if (corners.length >= 3) {
            site.outline = L.polygon(corners, { color: colour, weight: 2, fillColor: colour, fillOpacity: 0.15 });
            site.outline.bindPopup(function () { return buildPopup(site); }, { maxWidth: 360 });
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

    function countBy(readName) {
        var counts = {};
        for (var i = 0; i < sites.length; i++) {
            var name = readName(sites[i].data);
            counts[name] = (counts[name] || 0) + 1;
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

    // The tick boxes of the three lists that narrow the sites: list -> name -> { row, box, count }.
    var checkRows = { divisions: {}, statuses: {}, managers: {} };

    function fillChecks(listId, listName, counts, chosen) {
        var list = byId(listId);
        clear(list);
        checkRows[listName] = {};
        var names = Object.keys(counts).sort(function (a, b) { return a.localeCompare(b); });
        for (var i = 0; i < names.length; i++) {
            (function (name) {
                chosen[name] = true;
                checkRows[listName][name] = addCheck(list, name, counts[name], true, null, function (checked) {
                    chosen[name] = checked;
                    applyFilters();
                });
            })(names[i]);
        }
    }

    // Each list follows the others: its counts are the sites left by the other two lists and the
    // search box. A contracts manager with none left is hidden (and comes back, still ticked or
    // not as it was, when the other lists let their sites back in).
    function refreshList(listName, readName, hideEmpty) {
        var counts = {};
        var i;
        for (i = 0; i < sites.length; i++) {
            if (passesFilters(sites[i], listName)) {
                var name = readName(sites[i].data);
                counts[name] = (counts[name] || 0) + 1;
            }
        }
        var names = Object.keys(checkRows[listName]);
        var anyLeft = false;
        for (i = 0; i < names.length; i++) {
            var entry = checkRows[listName][names[i]];
            var left = counts[names[i]] || 0;
            if (entry.count) { entry.count.textContent = String(left); }
            entry.row.hidden = hideEmpty && left === 0;
            if (left === 0) { entry.row.classList.add("none-left"); } else { entry.row.classList.remove("none-left"); }
            if (left > 0) { anyLeft = true; }
        }
        return anyLeft;
    }

    function refreshLists() {
        refreshList("divisions", divisionOf, false);
        refreshList("statuses", statusOf, false);
        byId("managerNone").hidden = refreshList("managers", managerOf, true);
    }

    function buildPanel() {
        filters.divisions = {};
        filters.statuses = {};
        filters.managers = {};
        fillChecks("divisionList", "divisions", countBy(divisionOf), filters.divisions);
        fillChecks("statusList", "statuses", countBy(statusOf), filters.statuses);

        // Layers: the site outlines, then each group of drawn features.
        var layerList = byId("layerList");
        clear(layerList);
        var outlineCount = 0;
        var i;
        for (i = 0; i < sites.length; i++) {
            if (sites[i].outline) { outlineCount++; }
        }
        addCheck(layerList, "Site outlines", outlineCount, true, null, function (checked) {
            filters.outlines = checked;
            applyFilters();
        });
        var layerNames = Object.keys(featureGroups).sort(function (a, b) { return a.localeCompare(b); });
        for (i = 0; i < layerNames.length; i++) {
            (function (name) {
                addCheck(layerList, name, featureGroups[name].getLayers().length, true, null, function (checked) {
                    if (checked) {
                        featureGroups[name].addTo(map);
                    } else {
                        map.removeLayer(featureGroups[name]);
                    }
                });
            })(layerNames[i]);
        }

        // Contracts managers, with their pin colour.
        var managerList = byId("managerList");
        clear(managerList);
        checkRows.managers = {};
        var managerCounts = countBy(managerOf);
        var managerColours = {};
        for (i = 0; i < sites.length; i++) {
            managerColours[managerOf(sites[i].data)] = sites[i].colour;
        }
        var managerNames = Object.keys(managerCounts).sort(function (a, b) {
            if (a === UNASSIGNED) { return 1; }
            if (b === UNASSIGNED) { return -1; }
            return a.localeCompare(b);
        });
        for (i = 0; i < managerNames.length; i++) {
            (function (name) {
                filters.managers[name] = true;
                checkRows.managers[name] = addCheck(managerList, name, managerCounts[name], true, managerColours[name], function (checked) {
                    filters.managers[name] = checked;
                    applyFilters();
                });
            })(managerNames[i]);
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

    function setAllManagers(checked) {
        var names = Object.keys(filters.managers);
        for (var i = 0; i < names.length; i++) {
            filters.managers[names[i]] = checked;
            if (checkRows.managers[names[i]]) { checkRows.managers[names[i]].box.checked = checked; }
        }
        applyFilters();
    }

    // ---------------------------------------------------------------- filtering and search

    // True when the site is let through. "except" names one list to leave out of the test, which
    // is how that list's own counts are worked out.
    function passesFilters(site, except) {
        if (except !== "divisions" && !filters.divisions[divisionOf(site.data)]) { return false; }
        if (except !== "statuses" && !filters.statuses[statusOf(site.data)]) { return false; }
        if (except !== "managers" && !filters.managers[managerOf(site.data)]) { return false; }
        if (filters.text !== "" && site.searchText.indexOf(filters.text) === -1) { return false; }
        return true;
    }

    function applyFilters() {
        if (!map) { return; }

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
        if (map) { map.invalidateSize(); }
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

        byId("managersAll").addEventListener("click", function () { setAllManagers(true); });
        byId("managersNone").addEventListener("click", function () { setAllManagers(false); });
        byId("panelButton").addEventListener("click", function () {
            setPanel(byId("app").classList.contains("panel-closed"));
        });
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
    }

    start();
})();
