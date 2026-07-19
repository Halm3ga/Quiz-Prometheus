# Prometheus Quiz

A mobile-friendly real-time quiz buzzer app with **Quizmaster** and **Player** modes, branded with the Prometheus logo.

## Features

- **Quizmaster** creates a lobby with a random join code + **QR code**
- **Players** scan the QR code to join instantly — no URL typing
- Name required before play; optional teams
- Question phase (typed or verbal), then buzzers unlock
- Audio alert on quizmaster device when someone buzzes

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000

## Deploy online (free)

This app needs a live server for real-time play (GitHub Pages alone won't work). The easiest free setup is **GitHub + Render**:

### 1. Push to GitHub

```bash
git add .
git commit -m "Prometheus quiz app"
gh repo create prometheus-quiz --public --source=. --push
```

Or create a repo on [github.com/new](https://github.com/new) and push manually.

### 2. Deploy on Render

1. Go to [render.com](https://render.com) and sign up (free)
2. Click **New → Blueprint**
3. Connect your GitHub account and select the `prometheus-quiz` repo
4. Render reads `render.yaml` and deploys automatically
5. You'll get a public URL like `https://prometheus-quiz.onrender.com`

Share that URL once — after that, players only **scan the QR code** from the quizmaster screen.

> **Note:** Render's free tier sleeps after inactivity. The first visit may take ~30 seconds to wake up.

## How to play

1. **Quizmaster**: open the app → **Quizmaster** → share the QR code
2. **Players**: scan QR with phone camera → enter name → wait in lobby
3. **Quizmaster**: start question → open buzzers when ready
4. **Players**: tap **Buzz!**
5. **Quizmaster**: hears buzz sound, sees order → next round or end quiz

## Tech

- Node.js + Express + Socket.IO
- Vanilla HTML/CSS/JS, mobile-first
- Deployed via Render
