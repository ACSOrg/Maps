# Live Site Map

The web page for Advance Construction Scotland's staff sites map.

This repository holds the page only. It contains no site data. The page shows nothing
unless it is opened from the map's link, which ends in a code; the code is checked by a separate,
access-controlled data service, and the sites are then read from it.

## Files

- `index.html`, `style.css`, `app.js`: the page.
- `config.js`: the address of the data service and its publishable key. Both are safe to publish:
  the key only allows what the service's access rules allow.
- `vendor/`: the two libraries the page uses, kept here so it does not depend on another site
  being up: [Leaflet](https://leafletjs.com) 1.9.4 (BSD 2-Clause) and
  [supabase-js](https://github.com/supabase/supabase-js) 2.120.1 (MIT). Their licences are beside them.

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.

Never put a secret key, the map's link, or any site data, in this repository.
