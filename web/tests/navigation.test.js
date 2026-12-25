import test from "node:test";
import assert from "node:assert/strict";
import { buildRouteIndex, locateOnRoute, navigationState, shouldReroute } from "../src/lib/navigation.js";

const points = [{lat: 12.97, lng: 77.59}, {lat: 12.97, lng: 77.61}];
const index = buildRouteIndex(points, []);
test("off-route point past destination is not an arrival", () => {
  const location = locateOnRoute(index, { lat: 12.972, lng: 77.611 });
  assert.ok(location.offRouteM > 60);
  assert.equal(navigationState(index, location).arrived, false);
});
test("destination is reached when the fix is on the path", () => {
  assert.equal(navigationState(index, locateOnRoute(index, points[1])).arrived, true);
});
test("two accurate off-route fixes trigger one reroute", () => {
  const initial = {count: 0, lastAttempt: 0};
  const first = shouldReroute(initial, 100, 10, 1000, false);
  assert.deepEqual(first, {count: 1, reroute: false});
  assert.equal(shouldReroute({...initial, count: first.count}, 100, 10, 2000, false).reroute, true);
});
test("no rerouting on poor accuracy, single spikes, pending requests, or cooldown", () => {
  const state = {count: 1, lastAttempt: 1000};
  assert.equal(shouldReroute(state, 300, 60, 25000, false).count, 0);
  assert.equal(shouldReroute(state, 300, null, 25000, false).count, 0);
  assert.equal(shouldReroute(state, 30, 10, 25000, false).count, 0);
  assert.equal(shouldReroute(state, 100, 10, 15000, false).reroute, false);
  assert.equal(shouldReroute(state, 100, 10, 25000, true).reroute, false);
});
