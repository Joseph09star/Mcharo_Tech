# Mcharo Tech Realtime Tracking Setup

## 1. Install backend dependencies

```powershell
npm install
```

## 2. Add environment variables

Copy `.env.example` to `.env` and set:

```txt
PORT=3000
TRACKER_API_KEY=replace-with-a-strong-secret
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json
```

`service-account.json` should be a Firebase service account key downloaded from your Firebase project.

## 3. Start the tracker API

```powershell
npm run dev
```

The API will run at:

```txt
http://localhost:3000
```

## 4. Tracker update endpoint

```txt
POST /api/tracker/update
```

Header:

```txt
x-api-key: your-secret-key
```

JSON body example:

```json
{
  "imei": "864223050123456",
  "latitude": -1.286389,
  "longitude": 36.817223,
  "speed": 54,
  "fuel": 220,
  "status": "online",
  "location": "Nairobi CBD",
  "heading": 180
}
```

## 5. What the API writes

- `vehicles/{vehicleId}`
  - updates status, speed, location, coordinates, fuel, and `lastTelemetryAt`
- `live_positions/{imei}`
  - stores the latest live coordinates and live telemetry

## 6. Frontend behavior

- Dashboard device creation still writes to `vehicles`
- Tracking page listens to `live_positions` in realtime
- If a live position exists for a vehicle IMEI, it overrides the saved coordinates/status on the map

## 7. Firestore rules

Use the rules in [firestore.rules](./firestore.rules).

