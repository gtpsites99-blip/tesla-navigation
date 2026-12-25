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

  // Dark-friendly tiles (Carto Dark Matter)
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    subdomains: 'abcd',
    maxZoom: 20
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

// Start
init();