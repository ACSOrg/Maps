// Live Site Map.
// Shows nothing until a member of staff signs in; every piece of data is then read from the
// map's database, which only answers signed-in staff. Text from the data is always put on the
// page as text (never as HTML).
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

    // Job numbers show on the pins from this zoom inwards; further out the pins are dots.
    var LABEL_ZOOM = 11;
    var PAGE_SIZE = 1000;
    var MAX_RESULTS = 30;

    var client = null;
    var map = null;
    var signedInUserId = null;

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

    function showSignIn(message, problem, allowButton) {
        byId("app").hidden = true;
        byId("signIn").hidden = false;
        byId("signInText").textContent = message || "Sign in with your work account to see the map.";
        byId("signInButton").hidden = (allowButton === false);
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

    // ---------------------------------------------------------------- signing in

    var pendingProblem = "";

    // A failed sign-in comes back with its reason in the address. Read it, then tidy the address.
    function readSignInProblem() {
        var problem = "";
        var places = [window.location.search, window.location.hash];
        for (var i = 0; i < places.length; i++) {
            var raw = places[i];
            if (!raw || raw.length < 2) { continue; }
            var values = new URLSearchParams(raw.substring(1));
            if (values.get("error_description")) {
                problem = values.get("error_description");
            } else if (values.get("error")) {
                problem = values.get("error");
            }
        }
        if (problem && window.history && window.history.replaceState) {
            window.history.replaceState(null, "", window.location.pathname);
        }
        return problem;
    }

    function signIn() {
        byId("signInProblem").hidden = true;
        client.auth.signInWithOAuth({
            provider: "azure",
            options: {
                scopes: "email",
                redirectTo: window.location.origin + window.location.pathname
            }
        }).then(function (result) {
            if (result.error) {
                showSignIn(null, "Sign-in could not start: " + result.error.message);
            }
        });
    }

    function signOut() {
        client.auth.signOut().then(function () {
            // Start clean, so nothing from the map is left on the page.
            window.location.reload();
        });
    }

    function sessionChanged(session) {
        if (!session) {
            signedInUserId = null;
            showSignIn(null, pendingProblem);
            pendingProblem = "";
            return;
        }

        // A refreshed session for the same person: nothing to reload.
        if (signedInUserId === session.user.id) { return; }
        signedInUserId = session.user.id;

        byId("userText").textContent = textOf(session.user.email);
        showApp();
        loadMap();
    }

    // ---------------------------------------------------------------- reading the data

    // Reads a whole table, a page at a time.
    async function readAll(table, orderColumn) {
        var rows = [];
        var from = 0;
        while (true) {
            var result = await client.from(table).select("*").order(orderColumn).range(from, from + PAGE_SIZE - 1);
            if (result.error) { throw new Error(result.error.message); }
            for (var i = 0; i < result.data.length; i++) { rows.push(result.data[i]); }
            if (result.data.length < PAGE_SIZE) { break; }
            from += PAGE_SIZE;
        }
        return rows;
    }

    async function loadMap() {
        setStatus("Loading the sites…");

        var siteRows, featureRows, updateRows;
        try {
            var answers = await Promise.all([
                readAll("live_map_site", "job_id"),
                readAll("live_map_feature", "feature_id"),
                readAll("live_map_update", "id")
            ]);
            siteRows = answers[0];
            featureRows = answers[1];
            updateRows = answers[2];
        } catch (problem) {
            setStatus("The map could not be loaded: " + problem.message);
            return;
        }

        buildMap();
        showUpdated(updateRows);

        if (siteRows.length === 0) {
            // The database gives an empty answer, not an error, to an account it doesn't allow.
            setStatus("There are no sites to show. Either the map has not been updated yet, or your account is not allowed to see it.");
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

        map.on("zoomend", showOrHideLabels);
        showOrHideLabels();
    }

    function showOrHideLabels() {
        var container = map.getContainer();
        if (map.getZoom() < LABEL_ZOOM) {
            container.classList.add("zoom-far");
        } else {
            container.classList.remove("zoom-far");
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
            var pin = make("div", "pin", textOf(data.job_number));
            pin.style.setProperty("--pin", colour);
            if (textOf(data.status).toLowerCase() === "off") { pin.classList.add("off"); }
            pin.title = textOf(data.job_number) + " " + textOf(data.job_name);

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

    function addFact(list, label, value) {
        list.appendChild(make("dt", null, label));
        list.appendChild(make("dd", null, textOf(value) === "" ? "-" : textOf(value)));
    }

    // The drill-down: who is on the site today. Asked for only when someone opens it.
    function loadPeople(site, box) {
        box.textContent = "Loading…";

        client.from("live_map_person")
            .select("person_name, job_title, plant, kind")
            .eq("job_id", site.data.job_id)
            .order("kind", { ascending: false })
            .order("job_title")
            .order("person_name")
            .then(function (result) {
                clear(box);

                if (result.error) {
                    box.textContent = "The people on this site could not be loaded.";
                    return;
                }
                if (result.data.length === 0) {
                    box.textContent = "Nobody is down for this site today.";
                    return;
                }

                var staff = [];
                var labour = [];
                for (var i = 0; i < result.data.length; i++) {
                    if (textOf(result.data[i].kind).toLowerCase() === "labour") {
                        labour.push(result.data[i]);
                    } else {
                        staff.push(result.data[i]);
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
        if (count !== null) { row.appendChild(make("span", "count", count)); }
        list.appendChild(row);
        return box;
    }

    function divisionOf(data) {
        return textOf(data.division) === "" ? "No division" : textOf(data.division);
    }

    function statusOf(data) {
        return textOf(data.status) === "" ? "No status" : textOf(data.status);
    }

    function fillChecks(listId, counts, chosen) {
        var list = byId(listId);
        clear(list);
        var names = Object.keys(counts).sort(function (a, b) { return a.localeCompare(b); });
        for (var i = 0; i < names.length; i++) {
            (function (name) {
                chosen[name] = true;
                addCheck(list, name, counts[name], true, null, function (checked) {
                    chosen[name] = checked;
                    applyFilters();
                });
            })(names[i]);
        }
    }

    var managerBoxes = {};

    function buildPanel() {
        filters.divisions = {};
        filters.statuses = {};
        filters.managers = {};
        fillChecks("divisionList", countBy(divisionOf), filters.divisions);
        fillChecks("statusList", countBy(statusOf), filters.statuses);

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
        managerBoxes = {};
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
                managerBoxes[name] = addCheck(managerList, name, managerCounts[name], true, managerColours[name], function (checked) {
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
            if (managerBoxes[names[i]]) { managerBoxes[names[i]].checked = checked; }
        }
        applyFilters();
    }

    // ---------------------------------------------------------------- filtering and search

    function passesFilters(site) {
        if (!filters.divisions[divisionOf(site.data)]) { return false; }
        if (!filters.statuses[statusOf(site.data)]) { return false; }
        if (!filters.managers[managerOf(site.data)]) { return false; }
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

        client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey);
        pendingProblem = readSignInProblem();

        byId("signInButton").addEventListener("click", signIn);
        byId("signOutButton").addEventListener("click", signOut);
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

        // Tells us straight away whether someone is signed in, and again whenever that changes.
        // The work is done a moment later, outside the callback, as the library asks.
        client.auth.onAuthStateChange(function (event, session) {
            window.setTimeout(function () { sessionChanged(session); }, 0);
        });
    }

    start();
})();
