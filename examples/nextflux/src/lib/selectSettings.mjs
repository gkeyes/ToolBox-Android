import { computed } from "nanostores";

// A persistent atom replaces its whole object on each edit. Share one stable
// projection per view so unrelated edits do not notify every mounted row.
export function selectSettings(store, keys) {
  let previous;
  return computed(store, value => {
    if (previous && keys.every(key => Object.is(previous[key], value[key]))) return previous;
    previous = Object.fromEntries(keys.map(key => [key, value[key]]));
    return previous;
  });
}
