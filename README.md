# Gino Zappia Security Solutions — Spatial UDP 3D

> **Live Web App (GitHub Pages):** https://ginozappia.github.io/spatial-udp-3d/
> *(Note: `http://localhost:8081` only opens when you are running the local Expo dev server on your computer. Use the GitHub Pages link above to open the hosted app directly from GitHub.)*

Live 3D geospatial GPS tracker built with **Expo React Native (Mobile + Desktop Web)**, **Google Maps Platform Photorealistic 3D Tiles** (with free Esri Satellite + OpenStreetMap 3D Buildings fallback), **SensaGram UDP telemetry**, **Unreal Engine 5 UDP streaming**, and **Supabase Realtime + Storage** for clickable GPS profiles with owner-only photo & video galleries.

## Key Features
- **Google Photorealistic 3D Tiles:** Streams real-world 3D buildings, trees, roads, and terrain directly inside Three.js with automatic WGS84 ground-surface alignment for every live GPS target, plus an **X-Ray / Solid** toggle.
- **Free Satellite + Textured 3D Fallback & Indoor Cutaway:** Switch seamlessly between **Google 3D**, **Esri Satellite + OSM 3D Buildings**, a **4-story indoor cutaway**, or custom imported **`.glb`** building models.
- **Clickable GPS Profiles & Owner-Only Media Uploads:** Click any 3D marker, floating tag, or target card to open that profile’s live telemetry and photo/video series gallery. Each phone authenticates automatically via **Supabase Anonymous Auth + Row Level Security (RLS)** so only the person holding that phone can upload or delete photos/videos on their own profile.
- **Live SensaGram UDP → Unreal Engine Bridge:** Receives 50 Hz Android GPS + barometer + orientation UDP packets on port `8080`, fuses them into 3D coordinates, forwards Unreal Engine centimeter coordinates (`ueX, ueY, ueZ`, Z-up) on UDP port `7777`, and relays live updates over WebSocket (`8082`).

## Quick Start
1. **Install dependencies:**
   ```powershell
   npm install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in:
   - `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` (Google Cloud key with **Map Tiles API** enabled)
   - `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`
3. **Set up Supabase schema & storage:**
   Run `supabase/schema.sql` in your Supabase SQL Editor and enable **Anonymous Sign-Ins** under **Authentication → Providers → Anonymous**.
4. **Launch Desktop Web & Mobile Expo Go:**
   ```powershell
   npx expo start --tunnel ngrok
   ```
   - Open **http://localhost:8081** on desktop, or scan the QR code in **Expo Go** on mobile.
5. **Start the UDP / Unreal Engine Bridge (optional):**
   ```powershell
   npm run bridge
   # Or run with 3 simulated 3D targets:
   npm run bridge:sim
   ```
