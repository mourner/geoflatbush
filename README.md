## geoflatbush [![Simply Awesome](https://img.shields.io/badge/simply-awesome-brightgreen.svg)](https://github.com/mourner/projects)

A geographic extension for [flatbush](https://github.com/mourner/flatbush), a very fast static 2D spatial index.
Performs nearest neighbors queries for geographic bounding boxes, taking Earth curvature and date line wrapping into account. Similar to [geokdbush](https://github.com/mourner/geokdbush), but for boxes instead of points.
Requires flatbush v4.11+ (use geoflatbush v2.3 with flatbush v4.10, or v2.2 with older versions).

```js
import {around} from 'geoflatbush';

around(index, 30.5, 50.5, 10); // return 10 nearest boxes to Kyiv
```

### API

#### `around(index, lng, lat[, maxResults, maxDistance, filterFn])`

Returns an array of item indices from the given Flatbush index in order of geographical distance from the given `lng, lat` point
(known as K nearest neighbors, or KNN).

```js
const ids = around(index, 30.5, 50.5, 5); // returns 5 ids around Kyiv
```

`maxResults` and `maxDistance` are `Infinity` by default. `maxDistance` is assumed in kilometers.

If given a `filterFn`, calls it on items that potentially belong to the results (passing the item's index)
and only includes an item if the function returned a truthy value.

#### `within(index, lng, lat, radius[, filterFn])`

Returns an array of item indices from the given Flatbush index within a `radius` (in kilometers)
of the given `lng, lat` point, in arbitrary order. Significantly faster than the equivalent
`around` query with a `maxDistance`, since it avoids maintaining a priority queue and sorting results.

```js
const ids = within(index, 30.5, 50.5, 20); // returns ids within 20km of Kyiv
```

If given a `filterFn`, calls it on items that potentially belong to the results (passing the item's index)
and only includes an item if the function returned a truthy value.

#### `distance(lng, lat, lng2, lat2)`

Returns the geographical distance between two given points in kilometers using the spherical law of cosines.