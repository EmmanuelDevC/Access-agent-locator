/* ============================================================
   Agent Locator — Main Application Logic
   jQuery + Leaflet + Leaflet MarkerCluster + Leaflet Routing Machine
   ============================================================ */

$(function () {

  /* ── State ──────────────────────────────────────────────── */
  var map = null;
  var markerMap = {};          // agentId → L.Marker
  var clusterGroup = null;
  var userMarker = null;
  var routingControls = [];
  var userLocation = null;     // { lat, lng }
  var nearestAgent = null;
  var selectedAgentId = null;
  var locating = false;

  var filteredAgents = agents.slice();  // starts as full list

  /* Virtual-scroll state */
  var ITEM_H = 64;
  var OVERSCAN = 5;
  var scrollTop = 0;
  var containerH = 400;

  /* ── Toast helper ───────────────────────────────────────── */
  function showToast(msg, type) {
    var icon = type === 'success'
      ? '<i class="bi bi-check-circle-fill"></i>'
      : '<i class="bi bi-exclamation-circle-fill"></i>';

    var $t = $('<div class="app-toast toast-' + (type || 'info') + '">' +
               icon + '<span class="toast-body">' + msg + '</span></div>');
    $('#toast-container').append($t);

    setTimeout(function () {
      $t.css('animation', 'toastOut 0.25s ease forwards');
      setTimeout(function () { $t.remove(); }, 260);
    }, 3500);
  }

  /* ── Distance (Haversine) ───────────────────────────────── */
  function getDistance(lat1, lng1, lat2, lng2) {
    var R = 6371;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLng = (lng2 - lng1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /* ── Popup HTML builder ─────────────────────────────────── */
  /* distText: optional string like "2.3 km away", pass null to omit */
  function buildPopupHtml(agent, distText) {
    return '<div style="min-width:190px;font-size:0.82rem;line-height:1.6;">' +
      '<strong style="display:block;font-size:0.88rem;margin-bottom:3px;">' + agent.agentName + '</strong>' +
      '<span>' + agent.district + ', ' + agent.region + '</span><br/>' +
      '<span>' + agent.street + '</span><br/>' +
      '<span>&#128222;&nbsp;' + agent.contact + '</span>' +
      (distText ? '<br/><em style="color:#555;">' + distText + '</em>' : '') +
      '<br/>' +
      '<button class="popup-dir-btn" data-agent-id="' + agent.id + '">' +
        '<i class="bi bi-navigation-fill"></i> Directions' +
      '</button>' +
      '</div>';
  }

  /* ── Place / refresh user location marker ───────────────── */
  function placeUserMarker(lat, lng) {
    if (userMarker) { map.removeLayer(userMarker); userMarker = null; }
    var userIcon = L.divIcon({
      html: '<div style="width:16px;height:16px;background:hsl(210,80%,35%);border:3px solid white;border-radius:50%;box-shadow:0 0 8px rgba(0,0,0,0.3);"></div>',
      iconSize: [16, 16],
      iconAnchor: [8, 8],
      className: ''
    });
    userMarker = L.marker([lat, lng], { icon: userIcon })
      .addTo(map)
      .bindPopup('<strong>You are here</strong>');
    userLocation = { lat: lat, lng: lng };
  }

  /* ── Navigate from user position to a specific agent ───── */
  function navigateToAgent(agent) {
    if (!navigator.geolocation) {
      showToast('Geolocation is not supported by your browser', 'error');
      return;
    }

    // Show a quick loading toast
    showToast('Getting your location\u2026', 'success');

    navigator.geolocation.getCurrentPosition(
      function (pos) {
        var lat = pos.coords.latitude;
        var lng = pos.coords.longitude;

        // Mark user position
        placeUserMarker(lat, lng);

        // Update global nearest agent state so header button also works
        nearestAgent = agent;
        $('#btn-directions').prop('disabled', false);

        // Fit both points into view
        var bounds = L.latLngBounds([[lat, lng], [agent.lat, agent.lng]]);
        map.fitBounds(bounds, { padding: [60, 60] });

        // Draw single-route to this agent
        clearRouting();
        var ctrl = L.Routing.control({
          waypoints: [L.latLng(lat, lng), L.latLng(agent.lat, agent.lng)],
          routeWhileDragging: false,
          addWaypoints: false,
          fitSelectedRoutes: false,   // we already fitted bounds above
          showAlternatives: false,
          lineOptions: {
            styles: [{ color: 'hsl(210,80%,35%)', weight: 5, opacity: 0.8 }],
            extendToWaypoints: true,
            missingRouteTolerance: 0
          }
        }).addTo(map);
        routingControls.push(ctrl);

        showToast('Routing to ' + agent.agentName, 'success');
      },
      function (err) {
        showToast('Could not get your location: ' + err.message, 'error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  /* ── Init Map ───────────────────────────────────────────── */
  function initMap() {
    map = L.map('map').setView([-6.8, 39.2], 7);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    clusterGroup = L.markerClusterGroup({
      maxClusterRadius: 50,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      iconCreateFunction: function (cluster) {
        var childMarkers = cluster.getAllChildMarkers();
        var count = cluster.getChildCount();
        var districtCount = {};
        childMarkers.forEach(function (m) {
          var d = m.options._district;
          if (d) districtCount[d] = (districtCount[d] || 0) + 1;
        });
        var entries = Object.entries(districtCount).sort(function (a, b) { return b[1] - a[1]; });
        var topDistrict = entries.length ? entries[0][0] : '';
        var size = count < 10 ? 32 : count < 50 ? 38 : 46;
        var fontSize = count >= 100 ? 7 : count >= 10 ? 8 : 9;

        return L.divIcon({
          html: '<div style="display:flex;flex-direction:column;align-items:center;position:relative;">' +
                '<svg width="' + (size + 8) + '" height="' + (size + 12) + '" viewBox="0 0 24 32" fill="none" xmlns="http://www.w3.org/2000/svg">' +
                '<path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 20 12 20s12-11 12-20c0-6.6-5.4-12-12-12z" fill="#ef7070"/>' +
                '<circle cx="12" cy="12" r="8" fill="white"/>' +
                '<text x="12" y="15" text-anchor="middle" font-size="' + fontSize + '" font-weight="700" fill="#c44040">' + count + '</text>' +
                '</svg>' +
                '<span style="font-size:10px;font-weight:700;color:#b94040;background:rgba(255,255,255,0.92);padding:1px 6px;border-radius:6px;margin-top:-2px;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.15);max-width:130px;overflow:hidden;text-overflow:ellipsis;">' + topDistrict + '</span>' +
                '</div>',
          className: 'custom-cluster-icon',
          iconSize: L.point(size + 8, size + 28),
          iconAnchor: L.point((size + 8) / 2, size + 12)
        });
      }
    });

    agents.forEach(function (agent) {
      var marker = L.marker([agent.lat, agent.lng], { _district: agent.district });
      marker.bindPopup(buildPopupHtml(agent, null));
      clusterGroup.addLayer(marker);
      markerMap[agent.id] = marker;
    });

    map.addLayer(clusterGroup);

    // Let the browser finish flex layout before Leaflet reads container size
    setTimeout(function () { map.invalidateSize(); }, 200);
  }

  /* ── Clear routing controls ─────────────────────────────── */
  function clearRouting() {
    routingControls.forEach(function (ctrl) {
      if (map) map.removeControl(ctrl);
    });
    routingControls = [];
  }

  /* ── Handle "Locate Me" (header button) ─────────────────── */
  function handleLocateMe() {
    if (locating) return;
    if (!navigator.geolocation) {
      showToast('Geolocation is not supported by your browser', 'error');
      return;
    }
    locating = true;
    $('#btn-locate').prop('disabled', true);
    $('#btn-locate .btn-label').text('Locating...');

    navigator.geolocation.getCurrentPosition(
      function (pos) {
        locating = false;
        $('#btn-locate').prop('disabled', false);
        $('#btn-locate .btn-label').text('Locate Me');

        var lat = pos.coords.latitude;
        var lng = pos.coords.longitude;

        placeUserMarker(lat, lng);

        // Find 5 nearest agents
        var sorted = agents.map(function (a) {
          return $.extend({}, a, { dist: getDistance(lat, lng, a.lat, a.lng) });
        }).sort(function (a, b) { return a.dist - b.dist; }).slice(0, 5);

        nearestAgent = sorted[0] || null;
        $('#btn-directions').prop('disabled', !nearestAgent);

        // Fit bounds
        var bounds = L.latLngBounds([[lat, lng]]);
        sorted.forEach(function (a) { bounds.extend([a.lat, a.lng]); });
        map.fitBounds(bounds, { padding: [50, 50] });

        // Update popups for 5 nearest agents to include distance
        sorted.forEach(function (a) {
          var marker = markerMap[a.id];
          if (marker) {
            marker.setPopupContent(buildPopupHtml(a, a.dist.toFixed(1) + ' km away'));
          }
        });

        // Draw routes to all 5 nearest agents
        clearRouting();
        var colors = [
          'hsl(210,80%,35%)', 'hsl(150,70%,35%)', 'hsl(30,80%,45%)',
          'hsl(340,70%,45%)', 'hsl(270,60%,45%)'
        ];
        sorted.forEach(function (a, i) {
          var ctrl = L.Routing.control({
            waypoints: [L.latLng(lat, lng), L.latLng(a.lat, a.lng)],
            routeWhileDragging: false,
            addWaypoints: false,
            fitSelectedRoutes: false,
            showAlternatives: false,
            lineOptions: {
              styles: [{ color: colors[i % colors.length], weight: 4, opacity: 0.7 }],
              extendToWaypoints: true,
              missingRouteTolerance: 0
            }
          }).addTo(map);
          routingControls.push(ctrl);
        });

        showToast('Showing routes to ' + sorted.length + ' nearest agents (closest: ' + sorted[0].dist.toFixed(1) + ' km)', 'success');
      },
      function (err) {
        locating = false;
        $('#btn-locate').prop('disabled', false);
        $('#btn-locate .btn-label').text('Locate Me');
        showToast('Could not get your location: ' + err.message, 'error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  /* ── Handle "Directions" (header button) ────────────────── */
  function handleDirections() {
    if (!userLocation) {
      showToast("Use 'Locate Me' first to find your position", 'error');
      return;
    }
    if (!nearestAgent) {
      showToast('No nearest agent found yet', 'error');
      return;
    }

    clearRouting();
    var ctrl = L.Routing.control({
      waypoints: [
        L.latLng(userLocation.lat, userLocation.lng),
        L.latLng(nearestAgent.lat, nearestAgent.lng)
      ],
      routeWhileDragging: false,
      addWaypoints: false,
      fitSelectedRoutes: true,
      showAlternatives: false,
      lineOptions: {
        styles: [{ color: 'hsl(210,80%,35%)', weight: 5, opacity: 0.7 }],
        extendToWaypoints: true,
        missingRouteTolerance: 0
      }
    }).addTo(map);
    routingControls.push(ctrl);

    showToast('Routing to ' + nearestAgent.agentName, 'success');
  }

  /* ── Handle "Reset" ─────────────────────────────────────── */
  function handleReset() {
    selectedAgentId = null;
    nearestAgent = null;
    clearRouting();

    if (userMarker) { map.removeLayer(userMarker); userMarker = null; }
    userLocation = null;

    $('#btn-directions').prop('disabled', true);

    // Restore all popups to original (no distance, with Directions button)
    agents.forEach(function (agent) {
      var marker = markerMap[agent.id];
      if (marker) {
        marker.setPopupContent(buildPopupHtml(agent, null));
      }
    });

    renderList(); // clear selection highlight
    map.setView([-6.8, 39.2], 7);
  }

  /* ── Select agent from sidebar ──────────────────────────── */
  function selectAgent(agentId) {
    selectedAgentId = agentId;
    renderList(); // re-render to update 'selected' class

    var agent = agents.find(function (a) { return a.id === agentId; });
    if (!agent || !map) return;

    var marker = markerMap[agent.id];
    if (marker) {
      map.setView([agent.lat, agent.lng], 15);
      clusterGroup.zoomToShowLayer(marker, function () {
        marker.openPopup();
      });
    }
  }

  /* ── Virtual scroll rendering ───────────────────────────── */
  function renderList() {
    var total = filteredAgents.length;
    var startIndex = Math.max(0, Math.floor(scrollTop / ITEM_H) - OVERSCAN);
    var endIndex   = Math.min(total, Math.ceil((scrollTop + containerH) / ITEM_H) + OVERSCAN);

    $('#agent-list-inner').css('height', total * ITEM_H + 'px');
    $('#agent-list-inner').empty();

    if (total === 0) {
      $('#no-agents-msg').show();
      return;
    }
    $('#no-agents-msg').hide();

    var fragment = document.createDocumentFragment();

    for (var i = startIndex; i < endIndex; i++) {
      var agent = filteredAgents[i];
      var top   = i * ITEM_H;
      var isSelected = (agent.id === selectedAgentId) ? ' selected' : '';

      var btn = document.createElement('button');
      btn.className = 'agent-item' + isSelected;
      btn.style.top = top + 'px';
      btn.setAttribute('data-id', agent.id);
      btn.innerHTML =
        '<div class="agent-name">' + escapeHtml(agent.agentName) + '</div>' +
        '<div class="agent-location"><i class="bi bi-geo-alt-fill"></i>' +
        escapeHtml(agent.district) + ', ' + escapeHtml(agent.region) + '</div>';

      fragment.appendChild(btn);
    }

    document.getElementById('agent-list-inner').appendChild(fragment);
  }

  /* ── Filter logic ───────────────────────────────────────── */
  function applyFilter() {
    var q = $('#search-input').val().toLowerCase().trim();
    var region = $('#region-filter').val();

    filteredAgents = agents.filter(function (a) {
      var matchSearch = !q ||
        a.agentName.toLowerCase().indexOf(q) !== -1 ||
        a.district.toLowerCase().indexOf(q) !== -1 ||
        a.region.toLowerCase().indexOf(q) !== -1;
      var matchRegion = !region || a.region === region;
      return matchSearch && matchRegion;
    });

    scrollTop = 0;
    $('#agent-list-scroll').scrollTop(0);
    updateCount();
    renderList();
  }

  function updateCount() {
    $('#sidebar-count-num').text(filteredAgents.length + ' of ' + agents.length + ' agents');
  }

  /* ── Populate region dropdown ───────────────────────────── */
  function populateRegions() {
    uniqueRegions.forEach(function (r) {
      $('#region-filter').append($('<option>').val(r).text(r));
    });
  }

  /* ── HTML escape utility ────────────────────────────────── */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ── Event bindings ─────────────────────────────────────── */
  $('#btn-locate').on('click', handleLocateMe);
  $('#btn-directions').on('click', handleDirections);
  $('#btn-reset').on('click', handleReset);

  $('#search-input').on('input', applyFilter);
  $('#region-filter').on('change', applyFilter);

  // Virtual scroll
  $('#agent-list-scroll').on('scroll', function () {
    scrollTop = this.scrollTop;
    renderList();
  });

  // Delegate click on agent items — bound to the persistent scroll container
  $('#agent-list-scroll').on('click', '.agent-item', function () {
    var id = parseInt($(this).attr('data-id'), 10);
    selectAgent(id);
  });

  // "Directions" button inside a popup — Leaflet injects popups into its own
  // DOM pane, so we delegate from document to catch them wherever they appear
  $(document).on('click', '.popup-dir-btn', function (e) {
    e.stopPropagation();
    var agentId = parseInt($(this).attr('data-agent-id'), 10);
    var agent = agents.find(function (a) { return a.id === agentId; });
    if (agent) {
      map.closePopup();          // close the popup before navigating
      navigateToAgent(agent);
    }
  });

  // Track container resize
  var resizeObs = new ResizeObserver(function (entries) {
    var entry = entries[0];
    if (entry) {
      containerH = entry.contentRect.height;
      renderList();
    }
  });
  resizeObs.observe(document.getElementById('agent-list-scroll'));

  // Invalidate map size whenever the window is resized
  $(window).on('resize', function () {
    if (map) map.invalidateSize();
  });

  /* ── Init ───────────────────────────────────────────────── */
  initMap();
  populateRegions();
  $('#agent-count').text(agents.length + ' agents');
  updateCount();
  renderList();
});
