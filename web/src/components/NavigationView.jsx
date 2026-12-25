import * as React from "react";
import { createPortal } from "react-dom";
import { MapContainer, TileLayer, Polyline, Circle, CircleMarker, useMap } from "react-leaflet";
import L from "leaflet";
import { X, Volume2, VolumeX, Crosshair, TriangleAlert, Flag, LocateFixed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ManeuverIcon } from "@/components/ManeuverIcon";
import { getLayer } from "@/lib/mapLayers";
import { SosButton } from "@/components/SosButton";
import { useFullscreenRoute } from "@/lib/useFullscreenRoute";
import {
  buildRouteIndex,
  locateOnRoute,
  navigationState,
  pointAtDistance,
  lerpAngle,
  routeBands,
  formatMeters,
  formatMinutes,
  etaFrom,
  shouldReroute,
} from "@/lib/navigation";
import { BAND_META, cn, normalizeScore, safetyBand } from "@/lib/utils";

const OFF_ROUTE_M = 60;
const ANNOUNCE_M = 45;

/** Strips the trailing " · 120 m" so spoken and headline text stay clean. */
function plain(text) {
  return (text ?? "").split(" · ")[0];
}

/**
 * Draws the walker and follows them, gliding between GPS fixes.
 *
 * Fixes land every 1-3 seconds, so anything driven straight off them moves in
 * visible jumps. This eases between them at display rate — but does it by
 * mutating the Leaflet marker directly rather than through React state.
 * Re-rendering at 60fps would reconcile every polyline on the map each frame,
 * which costs far more than the animation is worth.
 */
function SmoothWalker({ target, follow, recenter, onUserPan }) {
  const map = useMap();
  const markerRef = React.useRef(null);
  const rafRef = React.useRef(null);
  const tween = React.useRef({ current: null, from: null, to: null, start: 0 });
  const followRef = React.useRef(follow);
  followRef.current = follow;

  // Create the marker once; React never re-renders it.
  React.useEffect(() => {
    const icon = L.divIcon({
      className: "",
      html:
        '<div class="pt-walker" style="width:44px;height:44px;position:relative">' +
        '<div style="position:absolute;left:50%;top:50%;width:0;height:0;' +
        "transform:translate(-50%,-100%);border-left:11px solid transparent;" +
        'border-right:11px solid transparent;border-bottom:20px solid rgba(124,92,255,0.45)"></div>' +
        '<div style="position:absolute;left:50%;top:50%;width:16px;height:16px;border-radius:999px;' +
        "transform:translate(-50%,-50%);background:oklch(0.62 0.2 292);border:3px solid #fff;" +
        'box-shadow:0 2px 8px rgba(0,0,0,.45)"></div></div>',
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });

    const marker = L.marker([0, 0], {
      icon,
      interactive: false,
      keyboard: false,
      zIndexOffset: 1000,
      opacity: 0,
    }).addTo(map);
    markerRef.current = marker;

    return () => {
      marker.remove();
      markerRef.current = null;
    };
  }, [map]);

  // Panning by hand hands control back to the user.
  React.useEffect(() => {
    const onDragStart = () => onUserPan();
    map.on("dragstart", onDragStart);
    return () => map.off("dragstart", onDragStart);
  }, [map, onUserPan]);

  // Start a new tween whenever a fix moves the target.
  React.useEffect(() => {
    if (!markerRef.current) return undefined;
    if (!target) {
      markerRef.current.setOpacity(0);
      return undefined;
    }

    const t = tween.current;
    const prev = t.current;
    // First fix, or a jump big enough to be a reposition rather than walking:
    // snap instead of gliding across the city.
    const far =
      !prev ||
      Math.abs(target.lat - prev.lat) > 0.01 ||
      Math.abs(target.lng - prev.lng) > 0.01;

    t.from = far ? target : prev;
    t.to = target;
    t.start = performance.now();
    markerRef.current.setOpacity(1);

    const DURATION = far ? 0 : 1100;

    const apply = (p) => {
      t.current = p;
      markerRef.current?.setLatLng([p.lat, p.lng]);
      const el = markerRef.current?.getElement()?.querySelector(".pt-walker");
      // Rotate an inner element: Leaflet owns the transform on the icon root.
      if (el) el.style.transform = `rotate(${p.bearing ?? 0}deg)`;
      if (followRef.current) {
        // animate:false on purpose — this loop already interpolates, so
        // Leaflet's own easing would fight it. Zoom is left untouched.
        map.panTo([p.lat, p.lng], { animate: false });
      }
    };

    if (DURATION === 0) {
      apply(target);
      return undefined;
    }

    const tick = (now) => {
      const k = Math.min(1, (now - t.start) / DURATION);
      // easeInOutQuad — no hard start or stop at either end of a fix.
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      apply({
        lat: t.from.lat + (t.to.lat - t.from.lat) * e,
        lng: t.from.lng + (t.to.lng - t.from.lng) * e,
        bearing: lerpAngle(t.from.bearing ?? 0, t.to.bearing ?? 0, e),
      });
      if (k < 1) rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [target?.lat, target?.lng, target?.bearing, map]);

  // Re-centre immediately when following is switched back on.
  React.useEffect(() => {
    if (follow && tween.current.current) {
      const p = tween.current.current;
      map.setView([p.lat, p.lng], Math.max(map.getZoom(), 17), { animate: true });
    }
  }, [follow, recenter, map]);

  return null;
}

/** A coarse GPS fix is shown as a raw location plus its uncertainty radius, never as a turn cue. */
function CoarseLocation({ position, accuracy, follow, recenter }) {
  const map = useMap();
  React.useEffect(() => {
    if (follow && position) map.panTo([position.lat, position.lng], { animate: false });
  }, [map, position?.lat, position?.lng, follow, recenter]);
  if (!position) return null;
  const center = [position.lat, position.lng];
  return <>
    {Number.isFinite(accuracy) ? <Circle center={center} radius={accuracy} pathOptions={{color:"#766ef1", fillOpacity:0.12, weight:1}} /> : null}
    <CircleMarker center={center} radius={6} pathOptions={{color:"#fff", fillColor:"#766ef1", fillOpacity:0.8, weight:2}} />
  </>;
}

/**
 * Dedicated in-app navigation screen, shown only after the route preview's Start action.
 *
 * Takes the live GPS position from the parent, projects it onto the route, and
 * shows the current maneuver with a live distance countdown — the map-follows-you,
 * voice-prompted experience rather than a static list of directions.
 */
export function NavigationView({ route, position, accuracy, geoError, onRetryLocation, layerId, onExit, onReroute, routing, error }) {
  useFullscreenRoute();
  const reliableFix = position && Number.isFinite(accuracy) && accuracy <= 50;
  const livePosition = reliableFix ? position : null;
  const offRouteFixes = React.useRef({ count: 0, lastFix: null, lastAttempt: 0 });
  const [recenter, setRecenter] = React.useState(0);

  const [muted, setMuted] = React.useState(
    () => localStorage.getItem("protego.nav.muted") === "1",
  );
  const [following, setFollowing] = React.useState(true);
  const spokenFor = React.useRef({ index: -1, near: false });
  const layer = getLayer(layerId);

  const index = React.useMemo(
    () => buildRouteIndex(route?.route, route?.leg_instructions),
    [route],
  );

  const located = React.useMemo(
    () => locateOnRoute(index, livePosition),
    [index, livePosition?.lat, livePosition?.lng],
  );

  const nav = React.useMemo(() => {
    const speed = route?.duration_min > 0
      ? Math.max(1, (index?.total ?? 0) / 1000 / route.duration_min * 60)
      : 4.8;
    const result = navigationState(index, located, speed);
    return result && { ...result, arrived: result.arrived && accuracy != null && accuracy <= 35 };
  }, [index, located, route?.duration_min, accuracy]);

  React.useEffect(() => {
    offRouteFixes.current.count = 0;
    spokenFor.current = { index: -1, near: false };
  }, [route]);

  React.useEffect(() => {
    const state = offRouteFixes.current;
    // Count only successive GPS samples, not renders or network changes.
    if (!livePosition) {
      state.count = 0;
      state.lastFix = null;
      return;
    }
    if (state.lastFix === livePosition) return;
    state.lastFix = livePosition;
    const result = shouldReroute(state, nav?.offRouteM, accuracy, Date.now(), routing);
    state.count = result.count;
    if (result.reroute) {
      state.lastAttempt = Date.now();
      onReroute();
    }
  }, [livePosition, accuracy, nav?.offRouteM, routing, onReroute]);

  /*
   * Draw the walker on the route rather than at the raw fix. GPS wanders 10-30m
   * in a street canyon, which puts the dot through buildings; the projection is
   * already computed for progress, so reuse it. Heading comes from the route's
   * geometry too — steadier than a phone compass at walking pace.
   */
  const snapped = React.useMemo(() => {
    if (!livePosition) return null;
    if (!index || !nav || nav.offRouteM > OFF_ROUTE_M) return { ...livePosition, bearing: 0 };
    return pointAtDistance(index, nav.along);
  }, [index, nav?.along, nav?.offRouteM, livePosition?.lat, livePosition?.lng]);


  React.useEffect(() => {
    localStorage.setItem("protego.nav.muted", muted ? "1" : "0");
  }, [muted]);

  // --- voice guidance -------------------------------------------------------
  const speak = React.useCallback(
    (text) => {
      if (muted || !text || typeof window === "undefined" || !window.speechSynthesis) return;
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05;
      u.lang = "en-IN";
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    },
    [muted],
  );

  React.useEffect(() => {
    if (!nav?.step || nav.offRouteM > OFF_ROUTE_M) {
      window.speechSynthesis?.cancel();
      return;
    }
    // Announce once when a maneuver becomes current, then again on approach.
    if (spokenFor.current.index !== nav.stepIndex) {
      spokenFor.current = { index: nav.stepIndex, near: false };
      speak(
        nav.distanceToStepM > ANNOUNCE_M
          ? `In ${formatMeters(nav.distanceToStepM)}, ${plain(nav.step.text)}`
          : plain(nav.step.text),
      );
    } else if (!spokenFor.current.near && nav.distanceToStepM <= ANNOUNCE_M) {
      spokenFor.current.near = true;
      speak(plain(nav.step.text));
    }
  }, [nav?.stepIndex, nav?.distanceToStepM, nav?.step, nav?.offRouteM, speak]);

  React.useEffect(() => {
    if (nav?.arrived) speak("You have arrived at your destination.");
  }, [nav?.arrived, speak]);

  // Stop any queued speech when navigation closes.
  React.useEffect(() => () => window.speechSynthesis?.cancel(), []);

  // --- keep the screen on while walking ------------------------------------
  React.useEffect(() => {
    let lock = null;
    let cancelled = false;
    (async () => {
      try {
        lock = await navigator.wakeLock?.request("screen");
        if (cancelled) lock?.release();
      } catch {
        /* wake lock is a nice-to-have; ignore refusals */
      }
    })();
    return () => {
      cancelled = true;
      lock?.release?.().catch(() => {});
    };
  }, []);

  // --- route drawing --------------------------------------------------------
  // Follows the road: draws every point of the polyline, not the ~40-point
  // colouring sample. See routeBands().
  const segments = React.useMemo(
    () =>
      routeBands(route, {
        normalizeScore,
        safetyBand,
        colorFor: (band) => BAND_META[band].color,
      }),
    [route],
  );

  const destination = route?.route?.at(-1);
  const routeStart = route?.route?.[0];
  const offRoute = nav && nav.offRouteM > OFF_ROUTE_M;
  const waitingForFix = !livePosition;
  const locationHint = geoError || (position
    ? (Number.isFinite(accuracy) ? `Location accuracy is about ${Math.round(accuracy)} m. Waiting for a clearer GPS fix.` : "Waiting for a more accurate GPS fix.")
    : "Waiting for your current location.");
  const focusExit = React.useRef(null);
  const exitRef = React.useRef(onExit);
  exitRef.current = onExit;
  React.useEffect(() => {
    const background = document.getElementById("root");
    const alreadyInert = background?.hasAttribute("inert");
    background?.setAttribute("inert", "");
    focusExit.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") exitRef.current(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (!alreadyInert) background?.removeAttribute("inert");
    };
  }, []);

  // A portal guarantees app-wide navigation appears above the dashboard and
  // keeps it out of the ordinary page layout. It does not request browser fullscreen.
  return createPortal(
    <section role="dialog" aria-modal="true" aria-label="Active navigation" className="fixed inset-0 z-[100] isolate flex min-h-0 flex-col overflow-hidden bg-background">
      {/* The only maneuver displayed is the next one, without the instruction list. */}
      <div className="shrink-0 bg-primary text-primary-foreground px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-4" aria-live="polite">
          {waitingForFix ? (
            <>
              <LocateFixed className="size-10 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold">{position ? "Improving GPS accuracy" : "GPS needed"}</p>
                <p role="status" className="text-sm">{locationHint}</p>
              </div>
              <Button variant="secondary" size="sm" onClick={onRetryLocation}>Retry GPS</Button>
            </>
          ) : nav?.arrived ? (
            <><Flag className="size-10" aria-hidden /><p className="text-2xl font-semibold">Arrived</p></>
          ) : nav?.step && !offRoute ? (
            <>
              <div role="img" aria-label={nav.step.modifier ? `Next maneuver: ${nav.step.modifier}` : "Next maneuver"}>
                <ManeuverIcon type={nav.step.type} modifier={nav.step.modifier} className="size-14 shrink-0 sm:size-16" />
              </div>
              <div className="min-w-0">
                <p className="tnum text-3xl leading-none font-semibold sm:text-4xl">{formatMeters(nav.distanceToStepM)}</p>
                {nav.step.name ? <p className="mt-1 truncate text-sm font-medium">{nav.step.name}</p> : null}
              </div>
            </>
          ) : (
            <><TriangleAlert className="size-9" aria-hidden /><p className="text-lg font-semibold">{offRoute ? (routing ? "Rerouting" : "Off route") : "Guidance unavailable"}</p></>
          )}
        </div>
      </div>

      {error ? <p role="alert" className="bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</p> : null}
      {offRoute ? (
        <div role="status" className="flex shrink-0 items-center gap-2 bg-[var(--caution)] px-4 py-2 text-sm font-medium text-black">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">{routing ? "Updating the route…" : "You are off the route."}</span>
          <Button size="sm" variant="secondary" disabled={routing || !reliableFix} onClick={() => { offRouteFixes.current.lastAttempt = Date.now(); onReroute(); }}>
            Reroute
          </Button>
        </div>
      ) : null}

      {/* ---- Map ---- */}
      <div className="relative min-h-0 flex-1">
        <MapContainer
          center={[position?.lat ?? routeStart?.lat ?? 0, position?.lng ?? routeStart?.lng ?? 0]}
          zoom={17}
          zoomControl={false}
          className={cn("size-full", layer.invertInDark && "map-invert")}
        >
          <TileLayer attribution={layer.attribution} url={layer.url} maxZoom={layer.maxZoom} />

          {segments.map((seg, i) => (
            <Polyline
              key={i}
              positions={seg.positions}
              pathOptions={{ color: seg.color, weight: 8, opacity: 0.9, lineCap: "round" }}
            />
          ))}

          {destination ? (
            <CircleMarker
              center={[destination.lat, destination.lng]}
              radius={9}
              pathOptions={{
                color: "#fff",
                fillColor: "oklch(0.655 0.225 22)",
                fillOpacity: 1,
                weight: 3,
              }}
            />
          ) : null}

          {!reliableFix ? <CoarseLocation position={position} accuracy={accuracy} follow={following} recenter={recenter} /> : null}
          <SmoothWalker
            target={snapped}
            follow={following}
            recenter={recenter}
            onUserPan={() => setFollowing(false)}
          />
        </MapContainer>

        <div className="pointer-events-auto absolute left-3 bottom-6 z-[500]">
          {reliableFix ? <SosButton position={livePosition} kind="safety" size={54} /> : (
            <a href="tel:112" className="rounded-full bg-destructive px-3 py-2 text-sm font-semibold text-white" aria-label="Call emergency services at 112">SOS · 112</a>
          )}
        </div>
        <div className="pointer-events-none absolute right-3 bottom-6 z-[500] flex flex-col gap-2">
          <Button
            variant="outline"
            size="icon"
            className="pointer-events-auto shadow-lg"
            onClick={() => setMuted((v) => !v)}
            aria-label={muted ? "Turn voice guidance on" : "Turn voice guidance off"}
            title={muted ? "Voice off" : "Voice on"}
          >
            {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </Button>
          <Button
            size="icon"
            className="pointer-events-auto shadow-lg"
            disabled={!position}
            onClick={() => { setFollowing(true); setRecenter((n) => n + 1); }}
            aria-label="Recenter and follow my location"
            title="Re-centre"
            aria-pressed={following}
          >
            <Crosshair className="size-4" />
          </Button>
        </div>
      </div>

      {/* Compact ETA and distance, with a single clear exit. */}
      <footer className="shrink-0 border-t border-border bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="tnum text-xl leading-none font-semibold">{nav?.arrived ? "Arrived" : formatMinutes(offRoute ? null : nav?.remainingMin)}</p>
            <p className="tnum mt-1 text-xs text-muted-foreground">
              {nav?.arrived ? "Destination reached" : nav && !offRoute
                ? `${formatMeters(nav.remainingM)} · ${etaFrom(nav.remainingMin)}`
                : "Live estimate unavailable"}
            </p>
          </div>
          <Button ref={focusExit} variant="outline" size="icon" onClick={onExit} aria-label="Exit navigation">
            <X className="size-5" />
          </Button>
        </div>
      </footer>
    </section>,
    document.body,
  );
}
