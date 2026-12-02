<h1 align="center">QuestCompleter</h1>

<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=111111&height=200&section=header&text=QuestCompleter&fontSize=60&fontColor=ffffff" width="100%" alt="QuestCompleter Header">
</p>

<p align="center">
  <a href="https://github.com/itskonv1/QuestCompleter/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/License-GPL--3.0-blue.svg?style=for-the-badge" alt="License: GPL-3.0">
  </a>
  <img src="https://img.shields.io/badge/Platform-Equicord%20%7C%20Vencord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Compatibility">
  <img src="https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
</p>

<p align="center">
  <b>A background automation plugin for Equicord and Vencord that accepts new quests and completes eligible tasks in parallel with desynchronized timing and native telemetry guards.</b>
</p>

---

## Architecture Flow

```mermaid
flowchart LR
    A[Quests Detected / Auto-Fetch] --> B{Suspension & Stack Guard OK?}
    B -- Yes --> C[Jittered Native Enrollment]
    B -- No --> D[Safe Stand-Down]
    C --> E[Smart Task Router]
    E -- Watch Video --> F[1.0x Float Playback + Jitter]
    E -- Activity Achievement --> G[Hardened Native Proxy + OAuth Cleanup]
    E -- Play Activity / Console / Desktop --> H[Desynchronized Heartbeats]
    F --> I[Completion Confirmed]
    G --> I
    H --> I
    I --> J[Manual Claim in Discord UI]
```

---

## Key Capabilities

| Feature | Description |
| :--- | :--- |
| **Parallel Desynchronized Runners** | Accepts and runs all eligible quests simultaneously with independent phase offsets and randomized intervals |
| **V8 Stack Frame Sanitizer** | Preserves genuine Discord asset frames in `stack_trace` while stripping modded client frames, backed by a hard runtime readiness check |
| **Smart Platform Routing** | Prioritizes Video, Activity, and Console tasks over binary-fingerprinted `PLAY_ON_DESKTOP_V2` tasks |
| **Authentic Grid Enrollment** | Computes exact `QUEST_HOME_DESKTOP` row and column indices and honors `429` `retry_after` and suspension states |
| **Natural Video Telemetry** | Reports high-precision floating-point playback timestamps at randomized 6.2s to 8.6s intervals |
| **Hardened Activity Bridge** | Validates IPC sender origin, extracts proxy tickets properly, randomizes `instance_id`, and revokes temporary OAuth2 grants after completion |
| **Equicord & Vencord Support** | Uses standalone lazy store/action resolution (`QuestStore`) compatible with latest Discord builds on both Equicord and Vencord |

---

## Supported Quest Types

| Quest Task Type | Execution Strategy | Default Mode |
| :--- | :--- | :---: |
| `WATCH_VIDEO` | Natural `1.0x` floating-point timestamps with randomized intervals | Auto |
| `ACHIEVEMENT_IN_ACTIVITY` | Hardened IPC proxy bridge with automatic OAuth2 grant cleanup | Auto (Desktop) |
| `PLAY_ACTIVITY` | Desynchronized Activity heartbeats | Auto (Desktop) |
| `PLAY_ON_PLAYSTATION` | Console heartbeat routing (prioritized when PSN is linked) | Auto (Desktop) |
| `PLAY_ON_XBOX` | Console heartbeat routing (prioritized when Xbox is linked) | Auto (Desktop) |
| `PLAY_ON_DESKTOP` | Periodic game heartbeats with automatic yield when real game launches | Auto (Desktop) |
| `WATCH_VIDEO_ON_MOBILE` | Optional desktop video task injection | Opt-in |
| `PLAY_ON_DESKTOP_V2` | Optional fallback when no console or activity alternative exists | Opt-in |
| `STREAM_ON_DESKTOP` | Uses real active Go Live stream key when streaming in voice | Active Stream Only |
| `ACHIEVEMENT_IN_GAME` | Requires game-server SDK event | Manual |

---

## Installation

### 1. Clone into `src/userplugins`

```bash
git clone https://github.com/itskonv1/QuestCompleter.git src/userplugins/QuestCompleter
```

### 2. Build and Inject

```bash
pnpm install
pnpm build
pnpm inject
```

### 3. Enable and Restart Discord

1. Fully quit Discord from the system tray and relaunch it.
2. Open **User Settings** -> **Plugins**, search for **QuestCompleter**, and enable it.
3. Restart Discord once so the `stack_trace` protection patches initialize at startup.

---

## Configuration

| Setting | Default | Description |
| :--- | :---: | :--- |
| `autoStart` | `true` | Automatically accept and enroll in available quests. |
| `autoComplete` | `true` | Automatically complete enrolled quests in the background. |
| `parallelExecution` | `true` | Complete all active quests simultaneously with desynchronized timing. |
| `autoFetchQuests` | `true` | Periodically check for newly released quests in the background. |
| `showNotifications` | `true` | Show toast notifications when quests are enrolled or completed. |
| `showProgressBar` | `true` | Display live background progress on Discord quest bars and embeds. |
| `preventVideoPause` | `true` | Keep quest videos playing when the Discord window loses focus. |
| `completeVideoQuestsQuicker` | `false` | Fast forward video quests using elapsed enrollment time instead of natural playback. |
| `makeMobileVideoQuestsDesktopCompatible` | `false` | Allow mobile video quests to be completed from desktop. |
| `allowDesktopV2Fallback` | `false` | Allow Play on Desktop V2 heartbeats when no console or activity alternative exists. |
| `debugMode` | `false` | Log detailed quest runner diagnostics to the console. |

---

<p align="center">
  Developed by <b>@kon</b>
</p>
