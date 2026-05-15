import "dotenv/config";
import cors from "cors";
import express from "express";
import admin from "firebase-admin";

const app = express();
const port = Number(process.env.PORT || 3000);
const trackerApiKey = process.env.TRACKER_API_KEY || "";

if (!admin.apps.length) {
    admin.initializeApp({
        credential: admin.credential.applicationDefault()
    });
}

const db = admin.firestore();
const VEHICLES_COLLECTION = "vehicles";
const LIVE_POSITIONS_COLLECTION = "live_positions";

app.use(cors());
app.use(express.json());

function requireApiKey(req, res, next) {
    const providedKey = req.header("x-api-key") || req.query.apiKey || req.body.apiKey;
    if (!trackerApiKey || providedKey !== trackerApiKey) {
        res.status(401).json({ ok: false, error: "Unauthorized tracker request." });
        return;
    }
    next();
}

function normalizeTrackerPayload(payload) {
    const imei = String(payload.imei || "").trim();
    const latitude = Number(payload.latitude);
    const longitude = Number(payload.longitude);
    const speed = Number(payload.speed || 0);
    const fuel = payload.fuel === undefined ? undefined : Number(payload.fuel);
    const status = String(payload.status || "online").trim().toLowerCase();
    const location = String(payload.location || "").trim();
    const heading = payload.heading === undefined ? undefined : Number(payload.heading);

    if (!imei) {
        throw new Error("IMEI is required.");
    }

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        throw new Error("Valid latitude and longitude are required.");
    }

    return {
        imei,
        latitude,
        longitude,
        speed,
        fuel: Number.isFinite(fuel) ? fuel : null,
        status,
        location,
        heading: Number.isFinite(heading) ? heading : null,
        timestamp: admin.firestore.FieldValue.serverTimestamp()
    };
}

async function findVehicleByImei(imei) {
    const snapshot = await db
        .collection(VEHICLES_COLLECTION)
        .where("imei", "==", imei)
        .limit(1)
        .get();

    if (snapshot.empty) {
        return null;
    }

    return snapshot.docs[0];
}

app.get("/health", async (req, res) => {
    try {
        await db.collection("_health").doc("ping").set(
            { checkedAt: admin.firestore.FieldValue.serverTimestamp() },
            { merge: true }
        );
        res.json({ ok: true, service: "mcharo-tracker-api" });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

app.post("/api/tracker/update", requireApiKey, async (req, res) => {
    try {
        const payload = normalizeTrackerPayload(req.body);
        const livePositionRef = db.collection(LIVE_POSITIONS_COLLECTION).doc(payload.imei);
        const vehicleDoc = await findVehicleByImei(payload.imei);

        await livePositionRef.set(
            {
                imei: payload.imei,
                coordinates: [payload.latitude, payload.longitude],
                latitude: payload.latitude,
                longitude: payload.longitude,
                speed: payload.speed,
                fuel: payload.fuel,
                status: payload.status,
                location: payload.location,
                heading: payload.heading,
                updatedAt: payload.timestamp
            },
            { merge: true }
        );

        if (vehicleDoc) {
            await vehicleDoc.ref.set(
                {
                    coordinates: [payload.latitude, payload.longitude],
                    speed: payload.speed,
                    status: payload.status,
                    location: payload.location || admin.firestore.FieldValue.delete(),
                    fuel: payload.fuel ?? admin.firestore.FieldValue.delete(),
                    lastTelemetryAt: payload.timestamp
                },
                { merge: true }
            );
        }

        res.json({
            ok: true,
            imei: payload.imei,
            linkedVehicleId: vehicleDoc?.id || null
        });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

app.listen(port, () => {
    console.log(`Mcharo tracker API listening on http://localhost:${port}`);
});
