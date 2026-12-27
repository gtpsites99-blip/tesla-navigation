// Tesla-style Navigation App
// Uses Leaflet + OpenStreetMap + OSRM + Nominatim

let map, userMarker, routeLine, currentPosition = null;
let isNavigating = false;
let watchId = null;
let currentRoute = null;
let currentSteps = [];
let currentStepIndex = 0;
let destination = null;
let homeLocation = null;
let workLocation = null;
let recentDestinations = JSON.parse(localStorage.getItem('teslaNavRecent') || '[]');

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const OSRM = 'https://router.project-osrm.org/route/v1/driving';

// UI elements
const searchInput = document.getElementById('search-input');
const searchResults = document.getElementById('search-results');
const searchClear = document.getElementById('search-clear');
const searchContainer = document.getElementById('search-container');
const nextTurn = document.getElementById('next-turn');
const turnDistance = document.getElementById('turn-distance');
const turnInstruction = document.getElementById('turn-instruction');
const turnRoad = document.getElementById('turn-road');
const idleView = document.getElementById('idle-view');
const routeView = document.getElementById('route-view');
const navView = document.getElementById('nav-view');
const etaEl = document.getElementById('eta');
const remainingTime = document.getElementById('remaining-time');
const remainingDist = document.getElementById('remaining-dist');
const navArrival = document.getElementById('nav-arrival');
const navTime = document.getElementById('nav-time');
const navDist = document.getElementById('nav-dist');
const speedDisplay = document.getElementById('speed-display');
const speedValue = document.getElementById('speed-value');
const toast = document.getElementById('toast');

// Init
function init() {
  map = L.map('map', {
    zoomControl: true,
    attributionControl: true
  }).setView([30.2672, -97.7431], 13); // Default Austin

  // Keyless OpenStreetMap tiles (no API key required)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19
  }).addTo(map);

  // User marker
  userMarker = L.marker([0, 0], {
    icon: L.divIcon({
      className: 'user-marker',
      html: '<div style="background:#3E6AE1;width:18px;height:18px;border-radius:50%;border:3px solid white;box-shadow:0 0 10px #3E6AE1;"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    })
  }).addTo(map);

  locateUser();
  setupEvents();
  registerSW();
  loadSavedPlaces();
  initCar3D();
  startCarWatch();
  setupProximityUI();
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2200);
}

function locateUser() {
  if (!navigator.geolocation) {
    showToast('Geolocation not supported');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude, longitude } = pos.coords;
      currentPosition = [latitude, longitude];
      userMarker.setLatLng(currentPosition);
      updateCarPose(latitude, longitude, pos.coords.heading);
      map.setView(currentPosition, 15);
      showToast('Location found');
    },
    err => showToast('Could not get location'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function setupEvents() {
  document.getElementById('locate-btn').addEventListener('click', locateUser);

  searchInput.addEventListener('input', debounce(handleSearch, 400));
  searchInput.addEventListener('focus', () => {
    if (searchInput.value) searchResults.classList.remove('hidden');
  });

  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchResults.classList.add('hidden');
    searchClear.classList.add('hidden');
  });

  document.getElementById('start-nav-btn').addEventListener('click', startNavigation);
  document.getElementById('cancel-route-btn').addEventListener('click', clearRoute);
  document.getElementById('end-nav-btn').addEventListener('click', endNavigation);

  document.getElementById('home-btn').addEventListener('click', () => {
    if (homeLocation) navigateTo(homeLocation.lat, homeLocation.lon, 'Home');
    else showToast('Set Home in settings (long-press map)');
  });

  document.getElementById('work-btn').addEventListener('click', () => {
    if (workLocation) navigateTo(workLocation.lat, workLocation.lon, 'Work');
    else showToast('Set Work by long-pressing the map');
  });

  // Long press map to set home/work or pin
  map.on('contextmenu', (e) => {
    const { lat, lng } = e.latlng;
    if (confirm('Set this location as Home?')) {
      homeLocation = { lat, lon: lng, name: 'Home' };
      localStorage.setItem('teslaNavHome', JSON.stringify(homeLocation));
      showToast('Home set');
    } else if (confirm('Set as Work instead?')) {
      workLocation = { lat, lon: lng, name: 'Work' };
      localStorage.setItem('teslaNavWork', JSON.stringify(workLocation));
      showToast('Work set');
    } else {
      navigateTo(lat, lng, 'Dropped pin');
    }
  });

  // Recent
  document.getElementById('recent-btn').addEventListener('click', showRecent);
}

function loadSavedPlaces() {
  try {
    homeLocation = JSON.parse(localStorage.getItem('teslaNavHome'));
    workLocation = JSON.parse(localStorage.getItem('teslaNavWork'));
  } catch (e) {}
}

async function handleSearch() {
  const q = searchInput.value.trim();
  searchClear.classList.toggle('hidden', !q);
  if (q.length < 3) {
    searchResults.classList.add('hidden');
    return;
  }

  try {
    const url = `${NOMINATIM}/search?q=${encodeURIComponent(q)}&format=json&limit=6&addressdetails=1`;
    const res = await fetch(url, { headers: { 'User-Agent': 'TeslaNavApp/1.0' } });
    const data = await res.json();
    renderSearchResults(data);
  } catch (e) {
    showToast('Search failed');
  }
}

function renderSearchResults(results) {
  searchResults.innerHTML = '';
  if (!results.length) {
    searchResults.innerHTML = '<div class="search-result">No results</div>';
  } else {
    results.forEach(r => {
      const div = document.createElement('div');
      div.className = 'search-result';
      div.innerHTML = `
        <div class="name">${r.display_name.split(',')[0]}</div>
        <div class="address">${r.display_name}</div>
      `;
      div.addEventListener('click', () => {
        searchResults.classList.add('hidden');
        searchInput.value = r.display_name.split(',')[0];
        navigateTo(parseFloat(r.lat), parseFloat(r.lon), r.display_name.split(',')[0]);
      });
      searchResults.appendChild(div);
    });
  }
  searchResults.classList.remove('hidden');
}

async function navigateTo(lat, lon, name) {
  if (!currentPosition) {
    showToast('Waiting for your location...');
    locateUser();
    return;
  }

  destination = { lat, lon, name };
  addRecent(destination);

  const [startLat, startLon] = currentPosition;
  const url = `${OSRM}/${startLon},${startLat};${lon},${lat}?overview=full&steps=true&geometries=geojson&annotations=true`;

  try {
    showToast('Calculating route...');
    const res = await fetch(url);
    const data = await res.json();
    if (data.code !== 'Ok' || !data.routes.length) {
      showToast('No route found');
      return;
    }

    currentRoute = data.routes[0];
    currentSteps = currentRoute.legs[0].steps;
    currentStepIndex = 0;

    drawRoute(currentRoute.geometry);
    showRoutePreview(currentRoute, name);
  } catch (e) {
    showToast('Routing failed');
  }
}

function drawRoute(geometry) {
  if (routeLine) map.removeLayer(routeLine);
  routeLine = L.geoJSON(geometry, {
    style: {
      color: '#3E6AE1',
      weight: 7,
      opacity: 0.9
    }
  }).addTo(map);
  map.fitBounds(routeLine.getBounds(), { padding: [80, 80] });
}

function showRoutePreview(route, name) {
  const duration = Math.round(route.duration / 60); // min
  const distance = (route.distance / 1609.34).toFixed(1); // mi
  const arrival = new Date(Date.now() + route.duration * 1000);
  const arrivalStr = arrival.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  etaEl.textContent = arrivalStr;
  remainingTime.textContent = formatDuration(duration);
  remainingDist.textContent = distance + ' mi';

  idleView.classList.add('hidden');
  routeView.classList.remove('hidden');
  navView.classList.add('hidden');
  nextTurn.classList.add('hidden');
  searchContainer.classList.remove('nav-active');
}

function startNavigation() {
  if (!currentRoute) return;
  isNavigating = true;
  routeView.classList.add('hidden');
  navView.classList.remove('hidden');
  nextTurn.classList.remove('hidden');
  searchContainer.classList.add('nav-active');
  speedDisplay.classList.remove('hidden');

  // Start watching position
  if (watchId) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(
    onPositionUpdate,
    err => console.warn(err),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
  );

  updateNavigationUI();
  speak('Navigation started');
  showToast('Navigation started');

  // Wake lock if available
  if ('wakeLock' in navigator) {
    navigator.wakeLock.request('screen').catch(() => {});
  }
}

function onPositionUpdate(pos) {
  const { latitude, longitude, speed, heading } = pos.coords;
  currentPosition = [latitude, longitude];
  userMarker.setLatLng(currentPosition);
  updateCarPose(latitude, longitude, heading);

  if (speed !== null && speed >= 0) {
    const mph = Math.round(speed * 2.23694);
    speedValue.textContent = mph;
  }

  if (isNavigating && heading !== null && heading >= 0) {
    // Optionally rotate map (Leaflet doesn't easily, but we can note)
  }

  if (isNavigating) {
    map.setView(currentPosition, Math.max(map.getZoom(), 16), { animate: true });
    updateNavigationProgress();
  }
}

function updateNavigationProgress() {
  if (!currentSteps.length || !currentPosition) return;

  // Simple step advancement based on distance to next maneuver
  const nextStep = currentSteps[currentStepIndex];
  if (!nextStep || !nextStep.maneuver) return;

  const maneuverLoc = nextStep.maneuver.location;
  const distToManeuver = getDistance(currentPosition[0], currentPosition[1], maneuverLoc[1], maneuverLoc[0]);

  // Advance step if very close
  if (distToManeuver < 30 && currentStepIndex < currentSteps.length - 1) {
    currentStepIndex++;
    const instr = getInstruction(currentSteps[currentStepIndex]);
    speak(instr);
  }

  updateNavigationUI(distToManeuver);
}

function updateNavigationUI(distToNext = null) {
  if (!currentRoute || !currentSteps.length) return;

  const step = currentSteps[currentStepIndex];
  const instr = getInstruction(step);
  const road = step.name || '';

  let distMi = 0;
  if (distToNext !== null) {
    distMi = distToNext / 1609.34;
  } else if (step.distance) {
    distMi = step.distance / 1609.34;
  }

  turnDistance.textContent = distMi < 0.1 ? Math.round(distToNext || 0) + ' ft' : distMi.toFixed(1) + ' mi';
  turnInstruction.textContent = instr;
  turnRoad.textContent = road ? 'onto ' + road : '';

  // Overall remaining (approximate from route duration remaining - simplified)
  const remainingSecs = currentRoute.duration * (1 - currentStepIndex / currentSteps.length);
  const remMin = Math.max(1, Math.round(remainingSecs / 60));
  const remDist = (currentRoute.distance * (1 - currentStepIndex / currentSteps.length) / 1609.34).toFixed(1);

  navTime.textContent = formatDuration(remMin);
  navDist.textContent = remDist + ' mi';
  const arrival = new Date(Date.now() + remainingSecs * 1000);
  navArrival.textContent = 'Arrive ' + arrival.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function getInstruction(step) {
  if (!step || !step.maneuver) return 'Continue';
  const type = step.maneuver.type;
  const modifier = step.maneuver.modifier || '';
  const map = {
    'turn': modifier ? `Turn ${modifier}` : 'Turn',
    'new name': 'Continue',
    'depart': 'Start',
    'arrive': 'You have arrived',
    'merge': 'Merge',
    'on ramp': 'Take the ramp',
    'off ramp': 'Take the exit',
    'fork': 'Keep ' + (modifier || 'straight'),
    'end of road': 'Turn ' + (modifier || ''),
    'continue': 'Continue',
    'roundabout': 'Enter roundabout',
    'rotary': 'Enter roundabout',
    'roundabout turn': 'At roundabout'
  };
  return map[type] || type.replace(/-/g, ' ');
}

function endNavigation() {
  isNavigating = false;
  if (watchId) navigator.geolocation.clearWatch(watchId);
  nextTurn.classList.add('hidden');
  navView.classList.add('hidden');
  speedDisplay.classList.add('hidden');
  searchContainer.classList.remove('nav-active');
  idleView.classList.remove('hidden');
  clearRoute();
  speak('Navigation ended');
  showToast('Navigation ended');
}

function clearRoute() {
  if (routeLine) {
    map.removeLayer(routeLine);
    routeLine = null;
  }
  currentRoute = null;
  currentSteps = [];
  destination = null;
  routeView.classList.add('hidden');
  idleView.classList.remove('hidden');
}

function addRecent(dest) {
  recentDestinations = recentDestinations.filter(d => d.name !== dest.name);
  recentDestinations.unshift(dest);
  if (recentDestinations.length > 8) recentDestinations.pop();
  localStorage.setItem('teslaNavRecent', JSON.stringify(recentDestinations));
}

function showRecent() {
  if (!recentDestinations.length) {
    showToast('No recent destinations');
    return;
  }
  searchResults.innerHTML = recentDestinations.map(d => `
    <div class="search-result" data-lat="${d.lat}" data-lon="${d.lon}" data-name="${d.name}">
      <div class="name">${d.name}</div>
      <div class="address">Recent</div>
    </div>
  `).join('');
  searchResults.classList.remove('hidden');
  searchResults.querySelectorAll('.search-result').forEach(el => {
    el.addEventListener('click', () => {
      navigateTo(parseFloat(el.dataset.lat), parseFloat(el.dataset.lon), el.dataset.name);
      searchResults.classList.add('hidden');
    });
  });
}

function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000; // meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function formatDuration(minutes) {
  if (minutes < 60) return minutes + ' min';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

function speak(text) {
  if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.0;
    u.pitch = 1.0;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }
}

function debounce(fn, delay) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
}


// ============================================================
// 3D 2006 Acura RL chase-cam (Three.js). Falls back to the 2D dot.
// ============================================================
let car3d = null; // { renderer, scene, camera, car, canvas }
let carLatLng = null;
let carHeadingDeg = 0;
let carHeadingTarget = 0;
let lastHeadingPoint = null;
let car3dFailed = false;

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
  } catch (e) {
    return false;
  }
}

function makeAcuraRL() {
  const THREE = window.THREE;
  const car = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd5dde6, metalness: 0.78, roughness: 0.26 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0e141c, metalness: 0.55, roughness: 0.08 });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xf2f6fa, metalness: 1.0, roughness: 0.12 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c2128, metalness: 0.45, roughness: 0.4 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x121212, roughness: 0.9, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xe6edf4, metalness: 0.95, roughness: 0.18 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xf7fcff, emissive: 0xcfe8ff, emissiveIntensity: 1.05, roughness: 0.12 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xc41224, emissive: 0xff2436, emissiveIntensity: 0.85, roughness: 0.28 });

  // Side profile of a 2006 Acura RL, nose toward +X in the shape, then rotated so nose points -Z.
  const profile = new THREE.Shape();
  profile.moveTo(-2.42, 0.26);
  profile.lineTo(-2.48, 0.52);
  profile.lineTo(-2.36, 0.78);
  profile.lineTo(-1.62, 0.86);   // trunk deck
  profile.lineTo(-1.18, 1.30);   // back glass
  profile.lineTo(0.28, 1.40);    // roof
  profile.lineTo(0.98, 0.96);    // windshield base
  profile.lineTo(1.95, 0.80);    // hood
  profile.lineTo(2.42, 0.64);    // nose
  profile.lineTo(2.46, 0.30);
  profile.lineTo(2.20, 0.22);
  profile.lineTo(-2.20, 0.22);
  profile.closePath();

  const bodyGeo = new THREE.ExtrudeGeometry(profile, {
    depth: 1.70,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.045,
    bevelSegments: 2
  });
  bodyGeo.translate(0, 0, -0.85);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  // shape +X (nose) -> world -Z, extrusion -> width
  body.rotation.y = Math.PI / 2;
  car.add(body);

  // Dark tinted greenhouse inset on top of the cabin
  const cabin = new THREE.Shape();
  cabin.moveTo(-1.05, 0.90);
  cabin.lineTo(-0.78, 1.28);
  cabin.lineTo(0.22, 1.36);
  cabin.lineTo(0.86, 0.98);
  cabin.closePath();
  const cabinGeo = new THREE.ExtrudeGeometry(cabin, { depth: 1.52, bevelEnabled: false });
  cabinGeo.translate(0, 0, -0.76);
  const glass = new THREE.Mesh(cabinGeo, glassMat);
  glass.rotation.y = Math.PI / 2;
  glass.position.y = 0.06;
  glass.scale.set(1.02, 1.03, 1.04);
  car.add(glass);

  // Wide Acura pentagonal chrome grille on the nose (-Z)
  const grilleShape = new THREE.Shape();
  grilleShape.moveTo(-0.50, 0.15);
  grilleShape.lineTo(0.50, 0.15);
  grilleShape.lineTo(0.42, -0.08);
  grilleShape.lineTo(0.0, -0.22);
  grilleShape.lineTo(-0.42, -0.08);
  grilleShape.closePath();
  const grille = new THREE.Mesh(new THREE.ShapeGeometry(grilleShape), chromeMat);
  grille.position.set(0, 0.50, -2.50);
  grille.rotation.y = Math.PI;
  car.add(grille);

  const grilleDark = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.14, 0.03), darkMat);
  grilleDark.position.set(0, 0.48, -2.48);
  car.add(grilleDark);

  // Acura-style horizontal chrome bar
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.035, 0.03), chromeMat);
  bar.position.set(0, 0.54, -2.51);
  car.add(bar);

  // Angular swept-back headlights, also visible from the side
  function headlight(side) {
    const g = new THREE.Group();
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.13, 0.05), headMat);
    front.position.set(side * 0.58, 0.60, -2.46);
    front.rotation.z = side * -0.18;
    front.rotation.y = side * 0.25;
    g.add(front);
    const sweep = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.10, 0.42), headMat);
    sweep.position.set(side * 0.86, 0.62, -2.22);
    g.add(sweep);
    return g;
  }
  car.add(headlight(1));
  car.add(headlight(-1));

  function taillight(side) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.05), tailMat);
    m.position.set(side * 0.55, 0.66, 2.48);
    return m;
  }
  car.add(taillight(1));
  car.add(taillight(-1));

  // Chrome side trim
  const trim = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.03, 3.4), chromeMat);
  trim.position.set(0, 0.46, 0.05);
  car.add(trim);

  const wheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 20);
  const rimGeo = new THREE.CylinderGeometry(0.19, 0.19, 0.26, 14);
  [[0.98, 0.33, -1.42], [-0.98, 0.33, -1.42], [0.98, 0.33, 1.38], [-0.98, 0.33, 1.38]].forEach(([x, y, z]) => {
    const tire = new THREE.Mesh(wheelGeo, tireMat);
    tire.rotation.z = Math.PI / 2;
    tire.position.set(x, y, z);
    car.add(tire);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.z = Math.PI / 2;
    rim.position.set(x * 1.02, y, z);
    car.add(rim);
  });

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.55, 28),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.06, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(0.72, 1.45, 1);
  shadow.position.y = 0.015;
  car.add(shadow);

  return car;
}

function initCar3D() {
  const canvas = document.getElementById('car3d');
  if (!canvas) return;
  if (!window.THREE || !webglAvailable()) {
    car3dFailed = true;
    return;
  }
  try {
    const THREE = window.THREE;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    // Chase cam: from the back and above, looking down about 50 degrees.
    camera.position.set(0, 6.8, 5.6);
    camera.lookAt(0, 0.4, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    scene.add(new THREE.HemisphereLight(0xf2f6ff, 0x2a3140, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(3.5, 8, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xb9d4ff, 0.45);
    fill.position.set(-4, 3, -3);
    scene.add(fill);

    const car = makeAcuraRL();
    car.scale.setScalar(0.59);
    scene.add(car);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      fallbackToDot();
    });

    car3d = { renderer, scene, camera, car, canvas };
    resizeCarCanvas();
    canvas.classList.add('active');
    if (userMarker) userMarker.setOpacity(0);

    map.on('move zoom zoomanim viewreset resize zoomend moveend', positionCarCanvas);
    window.addEventListener('resize', () => { resizeCarCanvas(); positionCarCanvas(); });

    const loop = () => {
      if (!car3d) return;
      // Smooth heading
      let d = carHeadingTarget - carHeadingDeg;
      while (d > 180) d -= 360;
      while (d < -180) d += 360;
      carHeadingDeg += d * 0.18;
      car3d.car.rotation.y = -THREE.MathUtils.degToRad(carHeadingDeg);
      positionCarCanvas();
      car3d.renderer.render(car3d.scene, car3d.camera);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch (e) {
    console.warn('3D car unavailable, using 2D marker', e);
    fallbackToDot();
  }
}

function fallbackToDot() {
  car3dFailed = true;
  car3d = null;
  const canvas = document.getElementById('car3d');
  if (canvas) canvas.classList.remove('active');
  if (userMarker) userMarker.setOpacity(1);
}

function resizeCarCanvas() {
  if (!car3d) return;
  // Fixed CSS size so the car stays the same screen size at every map zoom.
  const size = 120;
  car3d.canvas.style.width = size + 'px';
  car3d.canvas.style.height = size + 'px';
  car3d.renderer.setSize(size, size, false);
  car3d.camera.aspect = 1;
  car3d.camera.updateProjectionMatrix();
}

function positionCarCanvas() {
  if (!car3d || !map || !carLatLng) return;
  const latlng = L.latLng(carLatLng[0], carLatLng[1]);
  let pt = null;
  // During Leaflet zoom animations the map pane is CSS-transformed.
  // Follow that transform so the fixed-size car stays locked on the GPS point.
  const pane = map.getPane && map.getPane('mapPane');
  if (pane && map._animatingZoom) {
    const layerPt = map.latLngToLayerPoint(latlng);
    const tr = getComputedStyle(pane).transform;
    if (tr && tr !== 'none') {
      const m = new DOMMatrix(tr);
      const p = m.transformPoint(new DOMPoint(layerPt.x, layerPt.y));
      pt = L.point(p.x, p.y);
    }
  }
  if (!pt) pt = map.latLngToContainerPoint(latlng);
  car3d.canvas.style.left = pt.x + 'px';
  car3d.canvas.style.top = pt.y + 'px';
}

function bearingBetween(a, b) {
  const toRad = Math.PI / 180;
  const lat1 = a[0] * toRad, lat2 = b[0] * toRad;
  const dLon = (b[1] - a[1]) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function updateCarPose(lat, lon, heading) {
  const next = [lat, lon];
  carLatLng = next;
  const h = heading;
  if (typeof h === 'number' && isFinite(h) && h >= 0) {
    carHeadingTarget = h;
  } else if (lastHeadingPoint) {
    const moved = getDistance(lastHeadingPoint[0], lastHeadingPoint[1], lat, lon);
    if (moved > 2.5) {
      carHeadingTarget = bearingBetween(lastHeadingPoint, next);
      lastHeadingPoint = next;
    }
  }
  if (!lastHeadingPoint) lastHeadingPoint = next;
  else if (typeof h === 'number' && isFinite(h) && h >= 0) lastHeadingPoint = next;
  positionCarCanvas();
}

function startCarWatch() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(
    pos => {
      const { latitude, longitude, heading } = pos.coords;
      currentPosition = [latitude, longitude];
      if (userMarker) userMarker.setLatLng(currentPosition);
      updateCarPose(latitude, longitude, heading);
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
  );
}

// ============================================================
// Forward-facing proximity / collision warning (road ahead)
// ============================================================
const proximity = {
  on: false,
  stream: null,
  timer: null,
  prev: null,
  prevCover: { left: 0.02, ahead: 0.02, right: 0.02 },
  smooth: { left: 0, ahead: 0, right: 0 },
  hits: { left: 0, ahead: 0, right: 0 },
  lastVoice: 0,
  activeZone: null,
  clearTimer: null
};

const PROX_W = 160;
const PROX_H = 120;
const VOICE_COOLDOWN_MS = 3500;

function proximityMessage(zone) {
  if (zone === 'left') return 'Car close on your left';
  if (zone === 'right') return 'Car close on your right';
  return 'Car close ahead';
}

function setProximityToggle(on) {
  const btn = document.getElementById('proximity-toggle');
  const label = document.getElementById('proximity-toggle-label');
  if (!btn) return;
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (label) label.textContent = on ? 'Proximity On' : 'Proximity Off';
}

function clearProximityWarning() {
  const border = document.getElementById('proximity-border');
  const alertEl = document.getElementById('proximity-alert');
  if (border) border.classList.remove('flash');
  if (alertEl) alertEl.classList.add('hidden');
  document.querySelectorAll('.pip-zones span').forEach(s => s.classList.remove('hot'));
  proximity.activeZone = null;
}

function stopProximityCamera() {
  proximity.on = false;
  if (proximity.timer) {
    clearInterval(proximity.timer);
    proximity.timer = null;
  }
  if (proximity.stream) {
    proximity.stream.getTracks().forEach(t => t.stop());
    proximity.stream = null;
  }
  const video = document.getElementById('proximity-video');
  if (video) {
    video.srcObject = null;
  }
  const pip = document.getElementById('proximity-pip');
  if (pip) pip.classList.add('hidden');
  clearProximityWarning();
  proximity.prev = null;
  proximity.smooth = { left: 0, ahead: 0, right: 0 };
  proximity.hits = { left: 0, ahead: 0, right: 0 };
  setProximityToggle(false);
}

async function openForwardCamera() {
  const attempts = [
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 320 }, height: { ideal: 240 } }, audio: false },
    { video: true, audio: false }
  ];
  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      return await navigator.mediaDevices.getUserMedia(attempts[i]);
    } catch (e) {
      lastErr = e;
      const name = e && e.name;
      // Only fall back to a generic camera when the forward/environment constraint cannot be satisfied.
      if (i === 0 && (name === 'OverconstrainedError' || name === 'NotFoundError')) continue;
      throw e;
    }
  }
  throw lastErr;
}

async function startProximityCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Camera unavailable — proximity alerts unavailable');
    setProximityToggle(false);
    return;
  }
  try {
    const stream = await openForwardCamera();
    proximity.stream = stream;
    const video = document.getElementById('proximity-video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try { await video.play(); } catch (e) {}
    document.getElementById('proximity-pip').classList.remove('hidden');
    proximity.on = true;
    setProximityToggle(true);
    proximity.prev = null;
    proximity.timer = setInterval(sampleProximityFrame, 110);
    showToast('Forward proximity alerts on');
  } catch (e) {
    stopProximityCamera();
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError' || e.name === 'SecurityError');
    showToast(denied ? 'Camera access denied — proximity alerts unavailable' : 'Camera unavailable — proximity alerts unavailable');
  }
}

function toggleProximity() {
  if (proximity.on) stopProximityCamera();
  else startProximityCamera();
}

function sampleProximityFrame() {
  if (!proximity.on) return;
  const video = document.getElementById('proximity-video');
  if (!video || video.readyState < 2) return;

  if (!sampleProximityFrame.canvas) {
    const c = document.createElement('canvas');
    c.width = PROX_W;
    c.height = PROX_H;
    sampleProximityFrame.canvas = c;
    sampleProximityFrame.ctx = c.getContext('2d', { willReadFrequently: true });
  }
  const ctx = sampleProximityFrame.ctx;
  ctx.drawImage(video, 0, 0, PROX_W, PROX_H);
  const img = ctx.getImageData(0, 0, PROX_W, PROX_H).data;
  const gray = new Float32Array(PROX_W * PROX_H);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * img[p] + 0.587 * img[p + 1] + 0.114 * img[p + 2];
  }

  const prev = proximity.prev;
  proximity.prev = gray;
  if (!prev) return;

  const zones = [
    { name: 'left', x0: 0, x1: Math.floor(PROX_W / 3) },
    { name: 'ahead', x0: Math.floor(PROX_W / 3), x1: Math.floor(2 * PROX_W / 3) },
    { name: 'right', x0: Math.floor(2 * PROX_W / 3), x1: PROX_W }
  ];

  let threatZone = null;
  let threatScore = 0;

  zones.forEach(z => {
    let motion = 0, edges = 0, active = 0, count = 0;
    let minX = z.x1, maxX = z.x0, minY = PROX_H, maxY = 0;
    for (let y = 1; y < PROX_H - 1; y++) {
      for (let x = z.x0 + 1; x < z.x1 - 1; x++) {
        const i = y * PROX_W + x;
        const diff = Math.abs(gray[i] - prev[i]);
        const gx = Math.abs(gray[i + 1] - gray[i - 1]);
        const gy = Math.abs(gray[i + PROX_W] - gray[i - PROX_W]);
        const edge = gx + gy;
        count++;
        if (diff > 18) motion++;
        if (edge > 42) edges++;
        if (diff > 18 || (edge > 55 && diff > 8)) {
          active++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const motionRatio = motion / count;
    const edgeRatio = edges / count;
    const coverage = active / count;
    const bw = Math.max(0, maxX - minX);
    const bh = Math.max(0, maxY - minY);
    const boxFill = (bw * bh) / ((z.x1 - z.x0) * PROX_H);
    const prevC = proximity.prevCover[z.name] || 0.02;
    const growth = coverage / Math.max(prevC, 0.015);
    proximity.prevCover[z.name] = coverage * 0.65 + prevC * 0.35;

    const closeFill = coverage > 0.22 && boxFill > 0.38 && (motionRatio > 0.025 || edgeRatio > 0.08);
    const rapidGrowth = growth > 1.55 && coverage > 0.10 && motionRatio > 0.03;
    const raw = (closeFill ? 0.7 : 0) + (rapidGrowth ? 0.6 : 0) + Math.min(0.3, coverage);
    proximity.smooth[z.name] = proximity.smooth[z.name] * 0.55 + raw * 0.45;

    if (proximity.smooth[z.name] > 0.62 && (closeFill || rapidGrowth)) proximity.hits[z.name]++;
    else proximity.hits[z.name] = Math.max(0, proximity.hits[z.name] - 1);

    if (proximity.hits[z.name] >= 2 && proximity.smooth[z.name] > threatScore) {
      threatScore = proximity.smooth[z.name];
      threatZone = z.name;
    }
  });

  if (threatZone) triggerProximityAlert(threatZone, false);
  else if (proximity.activeZone) {
    if (!proximity.clearTimer) {
      proximity.clearTimer = setTimeout(() => {
        proximity.clearTimer = null;
        if (proximity.on) clearProximityWarning();
      }, 1200);
    }
  }
}

function triggerProximityAlert(zone, forceVoice) {
  if (!proximity.on && !forceVoice) return;
  if (proximity.clearTimer) {
    clearTimeout(proximity.clearTimer);
    proximity.clearTimer = null;
  }
  const msg = proximityMessage(zone);
  proximity.activeZone = zone;
  const border = document.getElementById('proximity-border');
  const alertEl = document.getElementById('proximity-alert');
  const text = document.getElementById('proximity-alert-text');
  if (border) border.classList.add('flash');
  if (alertEl) alertEl.classList.remove('hidden');
  if (text) text.textContent = msg;
  document.querySelectorAll('.pip-zones span').forEach(s => {
    s.classList.toggle('hot', s.dataset.zone === zone);
  });

  const now = Date.now();
  if (forceVoice || now - proximity.lastVoice > VOICE_COOLDOWN_MS) {
    proximity.lastVoice = now;
    speakProximity(msg);
    if (navigator.vibrate) {
      try { navigator.vibrate([250, 100, 250]); } catch (e) {}
    }
  }
}

function speakProximity(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.0;
  u.pitch = 1.0;
  u.volume = 1.0;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function setupProximityUI() {
  const btn = document.getElementById('proximity-toggle');
  if (!btn) return;
  setProximityToggle(false);
  btn.addEventListener('click', toggleProximity);
}

// Debug hooks used only for verification of heading rotation and the warning pipeline.
window.teslaNavDebug = {
  carState() {
    return {
      three: !!window.THREE,
      active: !!car3d,
      failed: car3dFailed,
      heading: carHeadingDeg,
      target: carHeadingTarget,
      latlng: carLatLng,
      rotationY: car3d ? car3d.car.rotation.y : null
    };
  },
  setHeading(deg) {
    carHeadingTarget = deg;
  },
  triggerProximityAlert(zone) {
    const pip = document.getElementById('proximity-pip');
    if (!proximity.on && pip) {
      // Allow visual verification only while the mode is on.
    }
    triggerProximityAlert(zone || 'ahead', true);
  },
  proximityOn() { return proximity.on; }
};

// Start after 3D car and proximity helpers are initialized
init();
