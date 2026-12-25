// Run from web after npm install --no-save --package-lock=false happy-dom@20.9.0:
// npm run build && node --test tests/navigation-start.integration.test.mjs
// HAPPY_DOM_MODULE can point at an isolated install's lib/index.js instead.
import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readFile, readdir } from "node:fs/promises";
const { Window } = await import(process.env.HAPPY_DOM_MODULE ?? "happy-dom");
const window = new Window({ url: "http://localhost:5173/map", settings: {
  disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true,
} });
for (const key of ["window","document","navigator","localStorage","sessionStorage","HTMLElement","HTMLInputElement","HTMLButtonElement","SVGElement","Element","Node","Event","MouseEvent","KeyboardEvent","CustomEvent","MutationObserver","ResizeObserver","getComputedStyle","requestAnimationFrame","cancelAnimationFrame","DOMRect","HTMLCanvasElement","HTMLImageElement"]) {
  const value = key === "window" ? window : window[key];
  Object.defineProperty(globalThis, key, {value: typeof value === "function" && ["getComputedStyle","requestAnimationFrame","cancelAnimationFrame"].includes(key) ? value.bind(window) : value, configurable:true, writable:true});
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.localStorage.setItem("protego.user", JSON.stringify({id:"test",name:"Test user",email:"test@example.invalid"}));
window.localStorage.setItem("protego.nav.muted","1");
const watchers = new Map();
let watchId=0;
let fix = { coords: { latitude:12.97, longitude:77.59, accuracy:122 }, timestamp:Date.now() };
Object.defineProperty(window.navigator,"geolocation",{value:{
  getCurrentPosition(ok){ok(fix);},
  watchPosition(ok){watchers.set(++watchId,ok);ok(fix);return watchId;},
  clearWatch(id){watchers.delete(id);},
}, configurable:true});
const sendFix=(lat,lng,accuracy)=>{fix={coords:{latitude:lat,longitude:lng,accuracy},timestamp:Date.now()};for(const ok of watchers.values()) ok(fix);};
const destination = {lat:12.97,lng:77.61};
const turn = {lat:12.97,lng:77.60, text:"Turn right onto Test road", name:"Test road", type:"turn", modifier:"right"};
const requests = [];
globalThis.fetch = async (raw, options={}) => {
  const url=String(raw);
  let body={};
  if(url.includes("nominatim") && url.includes("/search")) {
    body=[{name:"Test destination",display_name:"Test destination, Bengaluru, India",lat:"12.9700",lon:"77.6100",osm_type:"node",osm_id:1,class:"place",address:{city:"Bengaluru",state:"Karnataka"},importance:0.9}];
  } else if(url.includes("nominatim") && url.includes("/reverse")) {
    body={address:{city:"Bengaluru",country:"India",state:"Karnataka"}};
  } else if(url.includes("/api/safest-route")) {
    const request=JSON.parse(options.body); requests.push(request);
    const route=[request.stops[0], turn, request.stops.at(-1)];
    body={route, distance_km:2, duration_min:25, overall_safety:75, segment_scores:route.map(p=>({lat:p.lat,lng:p.lng,score:75})),stops:request.stops,leg_instructions:[{leg:0,steps:[turn,{...destination,text:"Arrive at destination",type:"arrive",modifier:"straight"}]}],instructions:["Turn right onto Test road","Arrive at destination"],legs:[{from_index:0,to_index:1,safety:75,distance_km:2}],osrm_error:null};
  } else if(url.includes("/api/hospitals-nearby")) {
    body={hospitals:[{name:"Test Hospital",distance_km:1}]};
  } else if(url.includes("/api/safety-point")) {
    body={score:75,nearest_police_km:1,features:{lamp_count_500m:10,camera_count_500m:20,police_count_500m:1,incident_count_500m:0}};
  }
  return new Response(JSON.stringify(body),{status:200,headers:{"Content-Type":"application/json"}});
};
window.fetch=globalThis.fetch;
const { createServer } = await import("vite");
const { default: reactPlugin } = await import("@vitejs/plugin-react");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const server = await createServer({root:process.cwd(),configFile:false,appType:"custom",plugins:[reactPlugin()],resolve:{alias:{"@":resolve("src")}},server:{middlewareMode:true,watch:null},optimizeDeps:{noDiscovery:true},});
const { default: MapPage } = await server.ssrLoadModule("/src/pages/MapPage.jsx");
const { default: Dashboard } = await server.ssrLoadModule("/src/pages/Dashboard.jsx");
const { AuthProvider } = await server.ssrLoadModule("/src/lib/auth.jsx");
const app = document.createElement("div");
app.id="root";
document.body.appendChild(app);
const root = createRoot(app);
const pause = ms => new Promise(r=>setTimeout(r,ms));
const render = async Component => React.act(async ()=>{root.render(React.createElement(MemoryRouter,null,React.createElement(AuthProvider,null,React.createElement(Component))));});
const byText = label => [...app.querySelectorAll("button")].find(b=>b.textContent.trim()===label);
const byLabel = label => document.querySelector(`button[aria-label="${label}"]`);
const click = async element => {
  assert.ok(element,"Expected visible button");
  assert.equal(element.disabled,false,"Expected enabled button");
  await React.act(async()=>{element.dispatchEvent(new window.MouseEvent("click",{bubbles:true,cancelable:true}));});
};
try {
  await test("route preview Start opens active navigation even at 122m GPS accuracy, then follows a precise fix and exits", async () => {
    await render(MapPage);
    const input=app.querySelector('input[role="combobox"]');
    assert.ok(input);
    await React.act(async()=>{
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;
      setter.call(input,"Test destination");
      input.dispatchEvent(new window.Event("input",{bubbles:true}));
      input.dispatchEvent(new window.Event("change",{bubbles:true}));
      await pause(550);
    });
    await React.act(async()=>{await pause(600)});
    await click(app.querySelector('[role="option"]'));
    await click(byText("Find safest route"));
    await React.act(async()=>{await pause(50)});
    const start=byLabel("Start navigation");
    assert.ok(start && start.closest('[aria-label="Route preview map"]'),"Start is inside the preview map");
    assert.ok(!app.textContent.includes("Turn by turn"),"No old turn list");
    assert.ok(!app.textContent.includes("Area details"),"Area Details has moved out of Route");
    await click(start);
    const active=document.querySelector('[aria-label="Active navigation"]');
    assert.ok(active,"Active screen opens instantly despite 122m fix");
    assert.ok(app.hasAttribute("inert"),"Dashboard is not interactive during navigation");
    assert.ok(!document.fullscreenElement,"No browser fullscreen API");
    assert.ok(active.textContent.includes("122 m"),"Explain coarse GPS fix honestly");
    assert.ok(!active.textContent.includes("Turn right onto"),"No verbose turn text");
    assert.equal(app.querySelector('[aria-label="Route preview map"]'),null,"Preview replaced by active screen");
    await React.act(async()=>{sendFix(12.97,77.592,8);await pause(30)});
    assert.ok(active.querySelector('[aria-label="Next maneuver: right"]'),"Next-turn icon visible when accurate");
    assert.ok(active.textContent.includes("Test road"),"Short road name available");
    assert.ok(!active.textContent.includes("Turn right onto"),"Only arrow and next turn distance/road");
    await click(byLabel("Recenter and follow my location"));
    await React.act(async()=>{sendFix(12.9720,77.5960,8);await pause(30)});
    await React.act(async()=>{sendFix(12.9721,77.5961,8);await pause(30)});
    assert.equal(requests.length,2,"Reroutes exactly once after two off-route fixes");
    assert.deepEqual(requests[1].stops[0],{lat:12.9721,lng:77.5961});
    assert.deepEqual(requests[1].stops.at(-1),destination);
    await click(byLabel("Exit navigation"));
    assert.ok(app.querySelector('[aria-label="Route preview map"]'),"Exit restores preview");
    assert.ok(!app.hasAttribute("inert"),"Exit restores dashboard interactivity");
  });
  await test("dashboard keeps Area Details beside nearest hospitals with responsive desktop and phone grid", async () => {
    await render(Dashboard);
    await React.act(async()=>{await pause(50)});
    const section=app.querySelector('[aria-label="Nearby hospitals and area details"]');
    assert.ok(section);
    assert.equal(section.children.length,2);
    assert.ok(section.children[0].textContent.includes("Nearest hospitals"));
    assert.ok(section.children[1].textContent.includes("Area details"));
    assert.ok(section.classList.contains("grid-cols-1"));
    assert.ok(section.classList.contains("lg:grid-cols-2"));
    // Verify generated CSS actually contains both classes and desktop media breakpoint.
    const cssName=(await readdir("dist/assets")).find(n=>n.endsWith(".css"));
    const css=await readFile(resolve("dist/assets",cssName),"utf8");
    assert.ok(css.includes(".grid-cols-1{grid-template-columns:repeat(1,minmax(0,1fr))}"));
    assert.ok(css.includes(".lg\\:grid-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}"));
    const desktopRule = css.indexOf(".lg\\:grid-cols-2");
    const mediaStart = css.lastIndexOf("@media ", desktopRule);
    assert.ok(css.slice(mediaStart,desktopRule).startsWith("@media (width>=64rem)"));
    window.happyDOM.setViewport({width:390,height:844});
    assert.equal(window.matchMedia("(min-width: 1024px)").matches,false);
    window.happyDOM.setViewport({width:1440,height:900});
    assert.equal(window.matchMedia("(min-width: 1024px)").matches,true);
  });
} finally {
  await React.act(async()=>root.unmount()); await server.close(); await window.happyDOM.close();
}
