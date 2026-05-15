import { auth, db, firebaseConfig } from "./firebase-config.js";
import {
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signOut
} from "https://www.gstatic.com/firebasejs/12.13.0/firebase-auth.js";
import { createUserWithEmailAndPassword, getAuth } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-auth.js";
import {
    addDoc,
    collection,
    deleteDoc,
    doc,
    getDocs,
    limit,
    onSnapshot,
    orderBy,
    query,
    serverTimestamp,
    setDoc,
    updateDoc
} from "https://www.gstatic.com/firebasejs/12.13.0/firebase-firestore.js";
import { deleteApp, initializeApp } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-app.js";

const STORAGE_KEYS = {
    session: "mcharoSession"
};

const COLLECTIONS = {
    vehicles: "vehicles",
    authorizedUsers: "authorized_users",
    livePositions: "live_positions"
};

const SUPER_ADMIN = {
    email: "masaojoseph12@gmail.com",
    password: "nampendasanamama",
    role: "admin"
};

const DEFAULT_VEHICLES = [
    {
        name: "Mcharo Truck A1",
        imei: "864223050123456",
        phone: "+255 712 000 000",
        deviceType: "GT06 Protocol",
        type: "Toyota Hilux",
        status: "online",
        speed: 45,
        fuel: 250,
        location: "Nairobi CBD",
        coordinates: [-1.286389, 36.817223],
        alerts: ["Overspeeding"],
        camera: "Front Dash",
        streamStatus: "live",
        notes: "Assigned to regional deliveries."
    },
    {
        name: "Mcharo Van B2",
        imei: "864223050987654",
        phone: "+255 712 111 111",
        deviceType: "Coban",
        type: "Ford Transit",
        status: "offline",
        speed: 0,
        fuel: 200,
        location: "Westlands Depot",
        coordinates: [-1.2676, 36.8108],
        alerts: ["Maintenance due"],
        camera: "Rear View",
        streamStatus: "buffering",
        notes: "Awaiting dispatch approval."
    },
    {
        name: "Mcharo Bus C3",
        imei: "864223051234567",
        phone: "+255 712 222 222",
        deviceType: "Teltonika",
        type: "Toyota Coaster",
        status: "online",
        speed: 62,
        fuel: 180,
        location: "Mombasa Road",
        coordinates: [-1.3197, 36.8951],
        alerts: [],
        camera: "Cabin Cam",
        streamStatus: "live",
        notes: "Carrying staff shuttle route."
    }
];

let fleetData = {
    vehicles: [],
    reminders: [],
    trips: []
};
let activeMap = null;
let activeMarkers = [];
let editingVehicleId = null;
let fleetInitialized = false;
let usingFirebase = true;
let currentUser = null;
let authorizedUsers = [];
let currentUserRole = null;
let lastDeviceSearchTerm = "";
let livePositionsByImei = new Map();

function isLoginPage() {
    return document.body.dataset.page === "login";
}

function isProtectedPage() {
    return !isLoginPage();
}

function normalizeEmail(email) {
    return email.trim().toLowerCase();
}

function makeUserDocId(email) {
    return normalizeEmail(email).replace(/[^a-z0-9]/g, "_");
}

function isSuperAdminEmail(email) {
    return normalizeEmail(email) === normalizeEmail(SUPER_ADMIN.email);
}

function generateTrips(vehicles) {
    return vehicles.map((vehicle, index) => ({
        id: `${vehicle.id || vehicle.imei}-trip`,
        vehicleName: vehicle.name,
        date: index % 2 === 0 ? "May 11, 2026" : "May 10, 2026",
        distance: `${Math.max(0, Number(vehicle.speed || 0) * 3 + 45)} km`,
        topSpeed: `${Math.max(Number(vehicle.speed || 0), 40)} km/h`,
        status: vehicle.status === "online" ? "In Progress" : "Paused"
    }));
}

function generateReminders(vehicles) {
    return vehicles.flatMap((vehicle) => {
        const reminders = [];
        if (vehicle.alerts && vehicle.alerts.length) {
            reminders.push({
                id: `${vehicle.id}-alert`,
                title: vehicle.alerts[0],
                vehicleName: vehicle.name,
                dueText: vehicle.status === "online" ? "Requires attention now" : "Review before dispatch",
                priority: "high",
                icon: "fa-triangle-exclamation"
            });
        }

        if (Number(vehicle.fuel || 0) < 190) {
            reminders.push({
                id: `${vehicle.id}-fuel`,
                title: "Fuel Check",
                vehicleName: vehicle.name,
                dueText: `Current fuel logged at ${vehicle.fuel}L`,
                priority: "medium",
                icon: "fa-gas-pump"
            });
        }

        if (!reminders.length) {
            reminders.push({
                id: `${vehicle.id}-service`,
                title: "Routine Inspection",
                vehicleName: vehicle.name,
                dueText: "No active issues reported",
                priority: "low",
                icon: "fa-tools"
            });
        }

        return reminders;
    });
}

function formatLastSeen(value) {
    if (!value) {
        return "No live update";
    }

    const maybeDate = typeof value.toDate === "function" ? value.toDate() : new Date(value);
    if (Number.isNaN(maybeDate.getTime())) {
        return "No live update";
    }

    return maybeDate.toLocaleString();
}

function applyLivePosition(vehicle) {
    const livePosition = livePositionsByImei.get(vehicle.imei);
    if (!livePosition) {
        return {
            ...vehicle,
            lastSeenText: vehicle.lastTelemetryAt ? formatLastSeen(vehicle.lastTelemetryAt) : "No live update"
        };
    }

    return {
        ...vehicle,
        coordinates: Array.isArray(livePosition.coordinates) ? livePosition.coordinates : vehicle.coordinates,
        speed: Number.isFinite(Number(livePosition.speed)) ? Number(livePosition.speed) : vehicle.speed,
        fuel: Number.isFinite(Number(livePosition.fuel)) ? Number(livePosition.fuel) : vehicle.fuel,
        status: livePosition.status || vehicle.status,
        location: livePosition.location || vehicle.location,
        heading: livePosition.heading ?? vehicle.heading,
        liveUpdatedAt: livePosition.updatedAt || null,
        lastSeenText: formatLastSeen(livePosition.updatedAt || vehicle.lastTelemetryAt)
    };
}

function buildFleetData(vehicles) {
    const normalizedVehicles = vehicles.map((vehicle) => ({
        alerts: [],
        coordinates: [-1.286389, 36.817223],
        streamStatus: "buffering",
        camera: "Front Dash",
        notes: "",
        phone: "",
        fuel: 0,
        speed: 0,
        location: "Unassigned location",
        status: "offline",
        deviceType: "GT06 Protocol",
        type: "Unknown Vehicle",
        lastTelemetryAt: null,
        ...vehicle
    })).map(applyLivePosition);

    return {
        vehicles: normalizedVehicles,
        reminders: generateReminders(normalizedVehicles),
        trips: generateTrips(normalizedVehicles)
    };
}

function syncDerivedData(vehicles) {
    fleetData = buildFleetData(vehicles);
    renderAll();
}

function saveFleetDraft() {
    try {
        localStorage.setItem("mcharoFleetDraft", JSON.stringify(fleetData));
    } catch (error) {
        // Ignore draft persistence failures.
    }
}

function restoreFleetDraft() {
    try {
        const stored = localStorage.getItem("mcharoFleetDraft");
        if (!stored) {
            return false;
        }

        const parsed = JSON.parse(stored);
        if (!parsed || !Array.isArray(parsed.vehicles)) {
            return false;
        }

        fleetData = parsed;
        renderAll();
        return true;
    } catch (error) {
        return false;
    }
}

function renderAuthorizedUsers() {
    const container = document.getElementById("authorizedUsersList");
    const section = document.getElementById("user-management-section");
    if (!container || !section) {
        return;
    }

    if (currentUserRole !== "admin") {
        section.style.display = "none";
        return;
    }

    section.style.display = "block";
    container.innerHTML = authorizedUsers.length
        ? authorizedUsers.map((user) => `
            <div class="user-row">
                <div class="user-meta">
                    <strong>${user.email}</strong>
                    <span>${user.role}</span>
                </div>
                ${user.email !== SUPER_ADMIN.email ? `<button class="btn-delete" type="button" onclick="removeAuthorizedUser('${user.id}')">Remove</button>` : `<span class="status-pill high">Super Admin</span>`}
            </div>
        `).join("")
        : `<p class="empty-state">No approved users found.</p>`;
}

function subscribeToAuthorizedUsers() {
    const usersQuery = query(collection(db, COLLECTIONS.authorizedUsers), orderBy("email"));

    onSnapshot(
        usersQuery,
        (snapshot) => {
            authorizedUsers = snapshot.docs.map((entry) => ({
                id: entry.id,
                ...entry.data()
            }));

            const activeEmail = currentUser?.email ? normalizeEmail(currentUser.email) : "";
            const matchedUser = authorizedUsers.find((user) => normalizeEmail(user.email) === activeEmail);
            currentUserRole = isSuperAdminEmail(activeEmail) ? "admin" : matchedUser?.role || null;

            renderWelcomeUser();
            renderAuthorizedUsers();

            if (currentUser && isProtectedPage() && !currentUserRole) {
                showNotification("Access Denied", "Your account is not approved by the admin.", "warning");
                signOut(auth);
            }
        },
        (error) => {
            showNotification("User Access Error", error.message, "warning");
        }
    );
}

async function ensureSuperAdminAccount() {
    const adminDocRef = doc(db, COLLECTIONS.authorizedUsers, makeUserDocId(SUPER_ADMIN.email));
    await setDoc(
        adminDocRef,
        {
            email: SUPER_ADMIN.email,
            role: SUPER_ADMIN.role,
            createdAt: serverTimestamp()
        },
        { merge: true }
    );
}

async function seedVehiclesIfEmpty() {
    const snapshot = await getDocs(query(collection(db, COLLECTIONS.vehicles), limit(1)));
    if (!snapshot.empty) {
        return;
    }

    await Promise.all(
        DEFAULT_VEHICLES.map((vehicle) =>
            addDoc(collection(db, COLLECTIONS.vehicles), {
                ...vehicle,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            })
        )
    );
}

function subscribeToVehicles() {
    const vehiclesQuery = query(collection(db, COLLECTIONS.vehicles), orderBy("name"));

    onSnapshot(
        vehiclesQuery,
        (snapshot) => {
            const vehicles = snapshot.docs.map((entry) => ({
                id: entry.id,
                ...entry.data()
            }));

            if (!fleetInitialized) {
                showNotification("Firebase Connected", "Realtime fleet sync is active.", "success");
                fleetInitialized = true;
            }

            syncDerivedData(vehicles);
        },
        (error) => {
            usingFirebase = false;
            if (!fleetInitialized) {
                syncDerivedData(DEFAULT_VEHICLES.map((vehicle, index) => ({ id: `demo-${index + 1}`, ...vehicle })));
                fleetInitialized = true;
            }
            showNotification("Firebase Error", `Live sync failed: ${error.message}`, "warning");
        }
    );
}

function subscribeToLivePositions() {
    const livePositionsQuery = query(collection(db, COLLECTIONS.livePositions), orderBy("updatedAt", "desc"));

    onSnapshot(
        livePositionsQuery,
        (snapshot) => {
            livePositionsByImei = new Map(
                snapshot.docs.map((entry) => [
                    entry.data().imei,
                    {
                        id: entry.id,
                        ...entry.data()
                    }
                ])
            );

            fleetData = buildFleetData(fleetData.vehicles);
            renderAll();
        },
        (error) => {
            showNotification("Live Positions Error", error.message, "warning");
        }
    );
}

function toggleDropdown() {
    const dropdown = document.getElementById("settingsDropdown");
    if (dropdown) {
        dropdown.classList.toggle("show");
    }
}

function getCoordinatesFromForm(formData, existingVehicle = {}) {
    const latitudeValue = formData.get("latitude")?.toString().trim() || "";
    const longitudeValue = formData.get("longitude")?.toString().trim() || "";
    const latitude = Number(latitudeValue);
    const longitude = Number(longitudeValue);

    if (latitudeValue !== "" && longitudeValue !== "" && Number.isFinite(latitude) && Number.isFinite(longitude)) {
        return [latitude, longitude];
    }

    if (Array.isArray(existingVehicle.coordinates) && existingVehicle.coordinates.length === 2) {
        return existingVehicle.coordinates;
    }

    return [-1.286389, 36.817223];
}

function openModal(vehicleId = null) {
    const modal = document.getElementById("deviceModal");
    if (!modal) {
        return;
    }

    editingVehicleId = vehicleId;
    const form = document.getElementById("deviceForm");
    const title = document.getElementById("modalTitle");
    const submit = document.getElementById("deviceSubmitBtn");

    if (form) {
        form.reset();
    }

    if (vehicleId) {
        const vehicle = fleetData.vehicles.find((item) => item.id === vehicleId);
        if (vehicle && form) {
            form.elements.namedItem("name").value = vehicle.name;
            form.elements.namedItem("imei").value = vehicle.imei;
            form.elements.namedItem("phone").value = vehicle.phone;
            form.elements.namedItem("deviceType").value = vehicle.deviceType;
            form.elements.namedItem("type").value = vehicle.type;
            form.elements.namedItem("status").value = vehicle.status;
            form.elements.namedItem("fuel").value = vehicle.fuel;
            form.elements.namedItem("speed").value = vehicle.speed;
            form.elements.namedItem("location").value = vehicle.location;
            form.elements.namedItem("camera").value = vehicle.camera;
            form.elements.namedItem("latitude").value = Array.isArray(vehicle.coordinates) ? vehicle.coordinates[0] : "";
            form.elements.namedItem("longitude").value = Array.isArray(vehicle.coordinates) ? vehicle.coordinates[1] : "";
            form.elements.namedItem("notes").value = vehicle.notes || "";
        }
    }

    if (title) {
        title.textContent = vehicleId ? "Update Device Details" : "Register New Device - MCHARO TECH";
    }

    if (submit) {
        submit.textContent = vehicleId ? "UPDATE DEVICE" : "SAVE DEVICE";
    }

    modal.style.display = "flex";
}

function closeModal() {
    const modal = document.getElementById("deviceModal");
    if (modal) {
        modal.style.display = "none";
    }
    editingVehicleId = null;
}

function showNotification(title, message, type = "info") {
    const container = document.getElementById("notification-container");
    if (!container) {
        return;
    }

    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    const icon = type === "warning" ? "fas fa-exclamation-triangle" : type === "success" ? "fas fa-check-circle" : "fas fa-info-circle";

    toast.innerHTML = `
        <i class="${icon}"></i>
        <div class="toast-content">
            <h4>${title}</h4>
            <p>${message}</p>
        </div>
    `;

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.animation = "fadeOut 0.5s ease forwards";
        setTimeout(() => toast.remove(), 500);
    }, 3500);
}

function getStats() {
    const vehicles = fleetData.vehicles;
    const onlineVehicles = vehicles.filter((vehicle) => vehicle.status === "online");
    const alertVehicles = vehicles.filter((vehicle) => Array.isArray(vehicle.alerts) && vehicle.alerts.length > 0);
    const fuelTotal = vehicles.reduce((sum, vehicle) => sum + Number(vehicle.fuel || 0), 0);

    return {
        total: vehicles.length,
        online: onlineVehicles.length,
        alerts: alertVehicles.length,
        fuel: fuelTotal
    };
}

function renderDashboard() {
    const totalCount = document.getElementById("dash-total-count");
    if (!totalCount) {
        return;
    }

    const stats = getStats();
    document.getElementById("dash-total-count").textContent = stats.total;
    document.getElementById("dash-online-count").textContent = stats.online;
    document.getElementById("dash-alert-count").textContent = stats.alerts;
    document.getElementById("dash-fuel-total").textContent = `${stats.fuel}L`;
}

function showDetails(category) {
    const section = document.getElementById("details-section");
    const content = document.getElementById("details-content");
    const title = document.getElementById("details-title");
    if (!section || !content || !title) {
        return;
    }

    section.style.display = "block";
    let rows = [];
    let heading = "Vehicle Details";
    let lastColumnTitle = "Status";

    if (category === "total") {
        heading = "All Registered Vehicles";
        lastColumnTitle = "Status";
        rows = fleetData.vehicles.map((vehicle) => ({
            name: vehicle.name,
            imei: vehicle.imei,
            type: vehicle.type,
            extra: `<span class="status-pill ${vehicle.status}">${vehicle.status}</span>`
        }));
    }

    if (category === "online") {
        heading = "Active Devices (Online)";
        lastColumnTitle = "Signal";
        rows = fleetData.vehicles
            .filter((vehicle) => vehicle.status === "online")
            .map((vehicle) => ({
                name: vehicle.name,
                imei: vehicle.imei,
                type: vehicle.type,
                extra: `<span class="status-pill online">Connected</span>`
            }));
    }

    if (category === "alerts") {
        heading = "Active Alerts & Warnings";
        lastColumnTitle = "Issue";
        rows = fleetData.vehicles
            .filter((vehicle) => Array.isArray(vehicle.alerts) && vehicle.alerts.length > 0)
            .map((vehicle) => ({
                name: vehicle.name,
                imei: vehicle.imei,
                type: vehicle.type,
                extra: vehicle.alerts.join(", ")
            }));
    }

    if (category === "fuel") {
        heading = "Fuel Consumption Breakdown";
        lastColumnTitle = "Today's Consumption";
        rows = fleetData.vehicles.map((vehicle) => ({
            name: vehicle.name,
            imei: vehicle.imei,
            type: vehicle.type,
            extra: `${vehicle.fuel}L`
        }));
    }

    title.textContent = heading;
    content.innerHTML = `
        <table>
            <thead>
                <tr>
                    <th>Name</th>
                    <th>IMEI</th>
                    <th>Type</th>
                    <th>${lastColumnTitle}</th>
                </tr>
            </thead>
            <tbody id="deviceTableBody">
                ${rows.length ? rows.map((row) => `
                    <tr>
                        <td>${row.name}</td>
                        <td>${row.imei}</td>
                        <td>${row.type}</td>
                        <td>${row.extra}</td>
                    </tr>
                `).join("") : `
                    <tr>
                        <td colspan="4" class="empty-state">No matching records found.</td>
                    </tr>
                `}
            </tbody>
        </table>
    `;

    section.scrollIntoView({ behavior: "smooth", block: "start" });
}

function hideDetails() {
    const panel = document.getElementById("details-section");
    if (panel) {
        panel.style.display = "none";
    }
}

function searchDevices() {
    const input = document.getElementById("deviceSearch");
    const tableBody = document.getElementById("deviceTableBody");
    if (!input || !tableBody) {
        return;
    }

    const term = input.value.toLowerCase();
    const rows = tableBody.getElementsByTagName("tr");

    Array.from(rows).forEach((row) => {
        const text = row.innerText.toLowerCase();
        row.style.display = text.includes(term) ? "" : "none";
    });
}

function renderDevicesTable(filter = "") {
    const body = document.getElementById("devicesTableBody");
    if (!body) {
        return;
    }

    lastDeviceSearchTerm = filter;
    const term = filter.trim().toLowerCase();
    const filteredVehicles = fleetData.vehicles.filter((vehicle) =>
        [vehicle.name, vehicle.imei, vehicle.phone, vehicle.type, vehicle.deviceType, vehicle.location]
            .join(" ")
            .toLowerCase()
            .includes(term)
    );

    body.innerHTML = filteredVehicles.length ? filteredVehicles.map((vehicle) => `
        <tr>
            <td>${vehicle.name}</td>
            <td>${vehicle.imei}</td>
            <td>${vehicle.phone}</td>
            <td>${vehicle.type}</td>
            <td>${vehicle.deviceType}</td>
            <td><span class="status-pill ${vehicle.status}">${vehicle.status}</span></td>
            <td>
                <button class="btn-edit" type="button" onclick="openModal('${vehicle.id}')"><i class="fas fa-edit"></i></button>
                <button class="btn-delete" type="button" onclick="deleteVehicle('${vehicle.id}')"><i class="fas fa-trash"></i></button>
            </td>
        </tr>
    `).join("") : `
        <tr>
            <td colspan="7" class="empty-state">No devices match your search.</td>
        </tr>
    `;
}

function renderReports() {
    const reportBody = document.getElementById("reportsTableBody");
    const reminderList = document.getElementById("reportReminderList");
    if (!reportBody || !reminderList) {
        return;
    }

    reportBody.innerHTML = fleetData.trips.map((trip) => `
        <tr>
            <td>${trip.vehicleName}</td>
            <td>${trip.date}</td>
            <td>${trip.distance}</td>
            <td>${trip.topSpeed}</td>
            <td><span class="status-pill ${trip.status.toLowerCase().replace(/\s+/g, "-")}">${trip.status}</span></td>
        </tr>
    `).join("");

    reminderList.innerHTML = fleetData.reminders.map((reminder) => `
        <div class="reminder-card ${reminder.priority === "high" ? "urgent" : ""}">
            <i class="fas ${reminder.icon}"></i>
            <div class="reminder-info">
                <h4>${reminder.title}</h4>
                <p>${reminder.vehicleName} - ${reminder.dueText}</p>
            </div>
        </div>
    `).join("");
}

function renderRemindersPage() {
    const list = document.getElementById("remindersList");
    const stats = document.getElementById("remindersStats");
    if (!list || !stats) {
        return;
    }

    const highPriority = fleetData.reminders.filter((reminder) => reminder.priority === "high").length;
    stats.innerHTML = `
        <div class="card">
            <i class="fas fa-bell"></i>
            <h3>${fleetData.reminders.length}</h3>
            <p>Total Reminders</p>
        </div>
        <div class="card alert">
            <i class="fas fa-exclamation-circle"></i>
            <h3>${highPriority}</h3>
            <p>High Priority</p>
        </div>
    `;

    list.innerHTML = fleetData.reminders.map((reminder) => `
        <article class="reminder-card ${reminder.priority === "high" ? "urgent" : ""}">
            <i class="fas ${reminder.icon}"></i>
            <div class="reminder-info">
                <h4>${reminder.title}</h4>
                <p>${reminder.vehicleName}</p>
                <p>${reminder.dueText}</p>
            </div>
            <span class="status-pill ${reminder.priority}">${reminder.priority}</span>
        </article>
    `).join("");
}

function renderStreams() {
    const container = document.getElementById("streamsGrid");
    if (!container) {
        return;
    }

    container.innerHTML = fleetData.vehicles.map((vehicle) => `
        <div class="video-card">
            <div class="video-placeholder">
                <div class="camera-controls">
                    <button class="control-btn" type="button" onclick="showNotification('Camera View', 'Opening ${vehicle.camera} for ${vehicle.name}.', 'info')"><i class="fas fa-expand"></i></button>
                    <button class="control-btn" type="button" onclick="showNotification('Stream Settings', 'Settings checked for ${vehicle.name}.', 'success')"><i class="fas fa-cog"></i></button>
                </div>
                <i class="fas ${vehicle.streamStatus === "live" ? "fa-video" : "fa-video-slash"}"></i>
                <p class="stream-note">${vehicle.streamStatus === "live" ? `Connected to ${vehicle.name}` : `Connecting to ${vehicle.name}...`}</p>
            </div>
            <div class="video-info">
                <span><i class="fas fa-camera"></i> ${vehicle.camera} - ${vehicle.name}</span>
                <span class="live-badge">${vehicle.streamStatus === "live" ? "LIVE" : "BUFFERING"}</span>
            </div>
        </div>
    `).join("");
}

function renderTrackingList() {
    const list = document.getElementById("trackingVehicleList");
    if (!list) {
        return;
    }

    list.innerHTML = fleetData.vehicles.map((vehicle) => `
        <button class="vehicle-item" type="button" onclick="focusVehicle('${vehicle.id}')">
            <span class="status-dot ${vehicle.status}"></span>
            <strong>${vehicle.name}</strong>
            <p>${vehicle.status === "online" ? `Speed: ${vehicle.speed} km/h` : "Status: Parked / Offline"}</p>
            <p>${vehicle.location}</p>
            <p>${Array.isArray(vehicle.coordinates) ? `${vehicle.coordinates[0]}, ${vehicle.coordinates[1]}` : "No coordinates"}</p>
            <p>Last seen: ${vehicle.lastSeenText || "No live update"}</p>
        </button>
    `).join("");
}

function initializeTrackingMap() {
    if (!window.L || !document.getElementById("map")) {
        return;
    }

    if (activeMap) {
        activeMap.remove();
    }

    activeMap = L.map("map").setView([-1.286389, 36.817223], 11);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
        attribution: "&copy; OpenStreetMap contributors"
    }).addTo(activeMap);

    activeMarkers = fleetData.vehicles
        .filter((vehicle) => Array.isArray(vehicle.coordinates) && vehicle.coordinates.length === 2)
        .map((vehicle) => {
        const carIcon = L.divIcon({
            html: `<i class="fas fa-car-side" style="color: ${vehicle.status === "online" ? "#E31E24" : "#888"}; font-size: 24px;"></i>`,
            className: "custom-div-icon"
        });

        const marker = L.marker(vehicle.coordinates, { icon: carIcon }).addTo(activeMap);
        marker.bindPopup(`<strong>${vehicle.name}</strong><br>${vehicle.location}<br>Status: ${vehicle.status}<br>Speed: ${vehicle.speed} km/h<br>Last seen: ${vehicle.lastSeenText || "No live update"}<br>Coords: ${vehicle.coordinates[0]}, ${vehicle.coordinates[1]}`);
        return { id: vehicle.id, marker };
    });

    if (activeMarkers.length) {
        const group = L.featureGroup(activeMarkers.map((entry) => entry.marker));
        activeMap.fitBounds(group.getBounds().pad(0.2));
    } else {
        showNotification("No Map Coordinates", "Add latitude and longitude to a device so it can appear on the live tracking map.", "warning");
    }
}

function focusVehicle(vehicleId) {
    const vehicle = fleetData.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) {
        return;
    }

    if (activeMap) {
        activeMap.setView(vehicle.coordinates, 13);
        const entry = activeMarkers.find((marker) => marker.id === vehicleId);
        if (entry) {
            entry.marker.openPopup();
        }
    }

    showNotification("Vehicle Selected", `${vehicle.name} is currently at ${vehicle.location}.`, "info");
}

async function deleteVehicle(vehicleId) {
    const vehicle = fleetData.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) {
        return;
    }

    if (!usingFirebase) {
        showNotification("Offline Demo Mode", "Firebase is unavailable, so delete is disabled.", "warning");
        return;
    }

    try {
        await deleteDoc(doc(db, COLLECTIONS.vehicles, vehicleId));
        showNotification("Device Removed", `${vehicle.name} has been removed from Firebase.`, "success");
    } catch (error) {
        showNotification("Delete Failed", error.message, "warning");
    }
}

function buildVehiclePayload(formData, existingVehicle = {}) {
    const status = formData.get("status").toString();
    const coordinates = getCoordinatesFromForm(formData, existingVehicle);

    return {
        name: formData.get("name").toString().trim(),
        imei: formData.get("imei").toString().trim(),
        phone: formData.get("phone").toString().trim(),
        deviceType: formData.get("deviceType").toString(),
        type: formData.get("type").toString().trim() || "Unknown Vehicle",
        status,
        fuel: Number(formData.get("fuel")) || 0,
        speed: Number(formData.get("speed")) || 0,
        location: formData.get("location").toString().trim() || "Unassigned location",
        coordinates,
        alerts: Array.isArray(existingVehicle.alerts) ? existingVehicle.alerts : [],
        camera: formData.get("camera").toString().trim() || "Front Dash",
        streamStatus: status === "online" ? "live" : "buffering",
        notes: formData.get("notes").toString().trim(),
        updatedAt: serverTimestamp()
    };
}

function setDeviceSubmitState(isSaving) {
    const submitButton = document.getElementById("deviceSubmitBtn");
    if (!submitButton) {
        return;
    }

    submitButton.disabled = isSaving;
    submitButton.textContent = isSaving ? "SAVING..." : (editingVehicleId ? "UPDATE DEVICE" : "SAVE DEVICE");
}

function upsertLocalVehicle(vehicle) {
    const existingIndex = fleetData.vehicles.findIndex((entry) => entry.id === vehicle.id);
    if (existingIndex >= 0) {
        fleetData.vehicles[existingIndex] = vehicle;
    } else {
        fleetData.vehicles.push(vehicle);
    }

    fleetData = buildFleetData(fleetData.vehicles);
    saveFleetDraft();
    renderAll();
}

async function handleDeviceSubmit(event) {
    event.preventDefault();
    const form = event.target;
    if (!form.reportValidity()) {
        showNotification("Incomplete Form", "Fill in the required device details before saving.", "warning");
        return;
    }

    const formData = new FormData(form);
    const name = formData.get("name").toString().trim();
    const imei = formData.get("imei").toString().trim();

    if (!name || !imei) {
        showNotification("Missing Details", "Device name and IMEI are required.", "warning");
        return;
    }

    const latitudeValue = formData.get("latitude")?.toString().trim() || "";
    const longitudeValue = formData.get("longitude")?.toString().trim() || "";
    if ((latitudeValue && !longitudeValue) || (!latitudeValue && longitudeValue)) {
        showNotification("Incomplete Coordinates", "Provide both latitude and longitude for live map tracking.", "warning");
        return;
    }

    const existingDuplicate = fleetData.vehicles.find((vehicle) => vehicle.imei === imei && vehicle.id !== editingVehicleId);
    if (existingDuplicate) {
        showNotification("Duplicate IMEI", "This IMEI is already assigned to another device.", "warning");
        return;
    }

    const existingVehicle = fleetData.vehicles.find((vehicle) => vehicle.id === editingVehicleId) || {};
    const localId = editingVehicleId || `local-${Date.now()}`;
    const payload = buildVehiclePayload(formData, existingVehicle);
    const optimisticVehicle = {
        id: localId,
        ...payload
    };

    setDeviceSubmitState(true);
    upsertLocalVehicle(optimisticVehicle);
    closeModal();
    showNotification("Saving Device", `${payload.name} is being saved to the system.`, "info");

    try {
        if (usingFirebase && editingVehicleId) {
            await updateDoc(doc(db, COLLECTIONS.vehicles, editingVehicleId), payload);
            showNotification("Device Updated", `${payload.name} has been updated in Firebase.`, "success");
        } else if (usingFirebase) {
            const firebasePayload = {
                ...payload,
                createdAt: serverTimestamp()
            };
            await addDoc(collection(db, COLLECTIONS.vehicles), firebasePayload);
            showNotification("Device Added", `${payload.name} is now saved to Firebase.`, "success");
        } else {
            showNotification("Saved Locally", `${payload.name} was added to the system, but Firebase is currently unavailable.`, "warning");
        }
    } catch (error) {
        showNotification("Save Failed", error.message, "warning");
    } finally {
        setDeviceSubmitState(false);
    }
}

async function handleUserCreate(event) {
    event.preventDefault();
    if (currentUserRole !== "admin") {
        showNotification("Access Denied", "Only the super admin can create operators.", "warning");
        return;
    }

    const form = event.target;
    const formData = new FormData(form);
    const email = normalizeEmail(formData.get("email").toString());
    const password = formData.get("password").toString();
    const role = formData.get("role").toString();

    if (!email || !password) {
        showNotification("Missing Details", "Operator email and password are required.", "warning");
        return;
    }

    try {
        const secondaryApp = initializeApp(firebaseConfig, `operator-creator-${Date.now()}`);
        const secondaryAuth = getAuth(secondaryApp);
        const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);

        await setDoc(doc(db, COLLECTIONS.authorizedUsers, makeUserDocId(email)), {
            email,
            role,
            uid: credential.user.uid,
            createdAt: serverTimestamp()
        }, { merge: true });

        await signOut(secondaryAuth);
        await deleteApp(secondaryApp);
        form.reset();
        showNotification("Operator Created", `${email} can now log in to the dashboard.`, "success");
    } catch (error) {
        showNotification("User Creation Failed", error.message, "warning");
    }
}

async function removeAuthorizedUser(userId) {
    if (currentUserRole !== "admin") {
        showNotification("Access Denied", "Only the super admin can remove users.", "warning");
        return;
    }

    const targetUser = authorizedUsers.find((user) => user.id === userId);
    if (targetUser && isSuperAdminEmail(targetUser.email)) {
        showNotification("Protected Account", "The super admin account cannot be removed.", "warning");
        return;
    }

    try {
        await deleteDoc(doc(db, COLLECTIONS.authorizedUsers, userId));
        showNotification("User Removed", "The user was removed from the approved access list.", "success");
    } catch (error) {
        showNotification("Remove Failed", error.message, "warning");
    }
}

function handleDeviceSearch(event) {
    renderDevicesTable(event.target.value);
}

async function handleLogin(event) {
    event.preventDefault();
    const email = document.getElementById("email");
    const password = document.getElementById("password");
    if (!email || !password) {
        return;
    }

    const emailValue = normalizeEmail(email.value);
    const passwordValue = password.value;

    if (!emailValue || !passwordValue) {
        showNotification("Missing Details", "Email and password are required.", "warning");
        return;
    }

    try {
        if (isSuperAdminEmail(emailValue) && passwordValue === SUPER_ADMIN.password) {
            try {
                await signInWithEmailAndPassword(auth, emailValue, passwordValue);
            } catch (error) {
                const signInError = error;
                try {
                    await createUserWithEmailAndPassword(auth, emailValue, passwordValue);
                } catch (createError) {
                    if (createError.code === "auth/email-already-in-use") {
                        throw signInError;
                    }
                    throw createError;
                }
            }
            await ensureSuperAdminAccount();
        } else {
            await signInWithEmailAndPassword(auth, emailValue, passwordValue);
        }
        showNotification("Login Successful", "Redirecting to your dashboard.", "success");
    } catch (error) {
        showNotification("Authentication Failed", error.message, "warning");
    }
}

async function handleLogout(event) {
    event.preventDefault();

    try {
        await signOut(auth);
        localStorage.removeItem(STORAGE_KEYS.session);
        window.location.href = "index.html";
    } catch (error) {
        showNotification("Logout Failed", error.message, "warning");
    }
}

function renderWelcomeUser() {
    const sessionText = document.getElementById("sessionUser");
    if (!sessionText) {
        return;
    }

    const roleLabel = currentUserRole ? ` (${currentUserRole})` : "";
    sessionText.textContent = currentUser?.email ? `${currentUser.email}${roleLabel}` : "Admin";
}

function persistSession(user) {
    if (!user) {
        localStorage.removeItem(STORAGE_KEYS.session);
        return;
    }

    const session = {
        uid: user.uid,
        email: user.email || "Admin",
        authenticated: true
    };

    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(session));
}

function updateLoginModeLabel() {
    const submitButton = document.getElementById("authSubmitBtn");
    const helperText = document.getElementById("authHelperText");

    if (!submitButton || !helperText) {
        return;
    }
    submitButton.textContent = "LOGIN TO DASHBOARD";
    helperText.textContent = "Sign in with an approved Firebase email and password.";
}

function observeAuthState() {
    return new Promise((resolve) => {
        onAuthStateChanged(auth, (user) => {
            currentUser = user || null;
            persistSession(currentUser);
            renderWelcomeUser();

            if (isLoginPage() && currentUser) {
                window.location.href = "dashboard.html";
                return;
            }

            if (isProtectedPage() && !currentUser) {
                window.location.href = "index.html";
                return;
            }

            resolve(currentUser);
        });
    });
}

function bindGlobalEvents() {
    const loginForm = document.getElementById("loginForm");
    if (loginForm) {
        loginForm.addEventListener("submit", handleLogin);
    }

    const deviceForm = document.getElementById("deviceForm");
    if (deviceForm) {
        deviceForm.addEventListener("submit", handleDeviceSubmit);
    }

    const deviceSubmitButton = document.getElementById("deviceSubmitBtn");
    if (deviceSubmitButton && deviceForm) {
        deviceSubmitButton.addEventListener("click", () => {
            deviceForm.requestSubmit();
        });
    }

    const userCreateForm = document.getElementById("userCreateForm");
    if (userCreateForm) {
        userCreateForm.addEventListener("submit", handleUserCreate);
    }

    const deviceSearchInput = document.getElementById("deviceSearchBar");
    if (deviceSearchInput) {
        deviceSearchInput.addEventListener("input", handleDeviceSearch);
    }

    document.querySelectorAll(".logout-btn").forEach((button) => {
        button.addEventListener("click", handleLogout);
    });

    window.addEventListener("click", (event) => {
        const dropdown = document.getElementById("settingsDropdown");
        const gearIcon = document.getElementById("gearIcon");
        const modal = document.getElementById("deviceModal");

        if (dropdown && gearIcon && !gearIcon.contains(event.target) && !dropdown.contains(event.target)) {
            dropdown.classList.remove("show");
        }

        if (modal && event.target === modal) {
            closeModal();
        }
    });
}

function renderAll() {
    renderWelcomeUser();
    renderDashboard();
    renderDevicesTable(lastDeviceSearchTerm);
    renderReports();
    renderRemindersPage();
    renderStreams();
    renderTrackingList();
    initializeTrackingMap();
}

function exposeGlobalActions() {
    window.toggleDropdown = toggleDropdown;
    window.openModal = openModal;
    window.closeModal = closeModal;
    window.showNotification = showNotification;
    window.showDetails = showDetails;
    window.hideDetails = hideDetails;
    window.searchDevices = searchDevices;
    window.focusVehicle = focusVehicle;
    window.deleteVehicle = deleteVehicle;
    window.removeAuthorizedUser = removeAuthorizedUser;
}

document.addEventListener("DOMContentLoaded", async () => {
    exposeGlobalActions();
    bindGlobalEvents();
    updateLoginModeLabel();
    restoreFleetDraft();

    const user = await observeAuthState();

    if (isLoginPage()) {
        return;
    }

    if (!user) {
        return;
    }

    try {
        await ensureSuperAdminAccount();
        subscribeToAuthorizedUsers();
        await seedVehiclesIfEmpty();
        subscribeToVehicles();
        subscribeToLivePositions();
    } catch (error) {
        usingFirebase = false;
        syncDerivedData(DEFAULT_VEHICLES.map((vehicle, index) => ({ id: `demo-${index + 1}`, ...vehicle })));
        showNotification("Firebase Setup Needed", `Using demo data because Firebase could not load: ${error.message}`, "warning");
    }

    if (document.body.dataset.page === "dashboard") {
        setTimeout(() => {
            const alertVehicle = fleetData.vehicles.find((vehicle) => Array.isArray(vehicle.alerts) && vehicle.alerts.length > 0);
            if (alertVehicle) {
                showNotification("Active Fleet Alert", `${alertVehicle.name}: ${alertVehicle.alerts[0]}.`, "warning");
            }
        }, 1200);
    }
});
