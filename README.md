<div align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:0d0e12,45:2b2f38,80:8d94a0,100:d8dce3&height=210&section=header&text=QuestCompleter&fontSize=56&fontColor=ffffff&fontAlignY=38&desc=farm%20discord%20quests%20in%20the%20background%20while%20chilling&descSize=16&descAlignY=62&animation=fadeIn" width="100%" alt="QuestCompleter Banner" />

  <p>
    <img src="https://readme-typing-svg.demolab.com?font=JetBrains+Mono&weight=600&size=18&duration=2600&pause=1000&color=D4D8DF&center=true&vCenter=true&width=600&height=36&lines=auto+accepts+and+runs+all+quests+at+once;smart+task+routing+and+clean+v8+stack+guard;auto+pauses+if+discord+suspends+quest+access;works+smooth+on+both+equicord+and+vencord" alt="QuestCompleter Tagline" />
  </p>

  <p>
    <a href="https://github.com/itskonv1/QuestCompleter/blob/main/LICENSE">
      <img src="https://img.shields.io/badge/License-GPL%203-1a1c22?style=for-the-badge&logo=gnu&logoColor=d8dce3&labelColor=0e0f13" alt="GPL 3 License" />
    </a>
    <img src="https://img.shields.io/badge/Works%20On-Equicord%20%7C%20Vencord-9aa1ad?style=for-the-badge&logo=discord&logoColor=ffffff&labelColor=1a1c22" alt="Equicord and Vencord" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-c4cad4?style=for-the-badge&logo=typescript&logoColor=1a1c22&labelColor=1a1c22" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Runners-Parallel-d8dce3?style=for-the-badge&labelColor=1a1c22" alt="Parallel Runners" />
  </p>
</div>

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/trophy.png" width="24" align="absmiddle" alt="Features" />
  &nbsp;What This Thing Does
</h2>

<p align="center">
  nobody wants to download a 90gb game or stare at a muted ad video just to grab 700 orbs or a profile decoration
  <br /><br />
  this plugin grabs new quests automatically and finishes them in the background in parallel using staggered human timing natural video timestamps clean stack trace sanitization and smart task routing so u just click claim when ur ready
</p>

<br />

| | Feature | What It Does |
| :---: | :--- | :--- |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/synchronize.png" width="22" alt="Parallel" /> | **Parallel Runners** | accepts eligible quests with jittered timing and runs them at the same time on offset clocks so nothing fires in bot bursts |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/shield.png" width="22" alt="Stack Guard" /> | **Stack Guard** | keeps real discord asset frames in stack traces while stripping modded frames and refuses to send requests if the startup patch is not live yet |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/controller.png" width="22" alt="Smart Router" /> | **Smart Task Router** | picks video activity and console tasks first so multi platform quests dodge fingerprinted desktop v2 tasks automatically |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/play.png" width="22" alt="Video" /> | **Natural Video Playback** | ticks smooth floating point timestamps at random intervals instead of robotic exact integers |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/key.png" width="22" alt="OAuth Cleanup" /> | **Activity Proxy and Cleanup** | completes activity achievement quests through a hardened native bridge then revokes the temporary oauth grant right after |
| <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/dashboard.png" width="22" alt="Dashboard" /> | **Live Status Panel** | shows stack guard status active progress bars and account suspension state right inside plugin settings |

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/workflow.png" width="24" align="absmiddle" alt="Flow" />
  &nbsp;How It Flows
</h2>

```mermaid
flowchart LR
    A[Quests Fetched] --> B{Stack Guard and Access OK}
    B -- No --> C[Safe Pause]
    B -- Yes --> D[Jittered Grid Enrollment]
    D --> E[Smart Task Router]
    E -- Watch Video --> F[Float Playback Runner]
    E -- Activity Achievement --> G[Hardened Native Proxy and OAuth Revoke]
    E -- Play Task --> H[Desynced Heartbeats]
    F --> I[Done Claim In Discord UI]
    G --> I
    H --> I
```

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/checklist.png" width="24" align="absmiddle" alt="Supported Tasks" />
  &nbsp;Supported Quest Types
</h2>

| Quest Task | How It Runs | Default |
| :--- | :--- | :---: |
| `WATCH_VIDEO` | natural 1x floating point timestamps with random intervals | Auto |
| `ACHIEVEMENT_IN_ACTIVITY` | hardened native ipc bridge with automatic oauth cleanup | Auto Desktop |
| `PLAY_ACTIVITY` | desynchronized activity heartbeats | Auto Desktop |
| `PLAY_ON_PLAYSTATION` | console heartbeats prioritized when psn is linked | Auto Desktop |
| `PLAY_ON_XBOX` | console heartbeats prioritized when xbox is linked | Auto Desktop |
| `PLAY_ON_DESKTOP` | periodic heartbeats that yield automatically if u launch the real game | Auto Desktop |
| `WATCH_VIDEO_ON_MOBILE` | optional desktop video compatibility toggle | Opt In |
| `PLAY_ON_DESKTOP_V2` | optional fallback when no console or activity alternative exists | Opt In |
| `STREAM_ON_DESKTOP` | only runs using ur real active stream key while actually streaming | Live Stream |
| `ACHIEVEMENT_IN_GAME` | requires game server sdk trigger | Manual |

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/download.png" width="24" align="absmiddle" alt="Install" />
  &nbsp;How To Install
</h2>

<p align="center">
  clone this into ur equicord or vencord userplugins folder then build and inject
</p>

```bash
git clone https://github.com/itskonv1/QuestCompleter.git src/userplugins/QuestCompleter
pnpm install --frozen-lockfile
pnpm build
pnpm inject
```

<p align="center">
  <b>1)</b> close discord fully from system tray and open it back up<br />
  <b>2)</b> open user settings then plugins search for <b>QuestCompleter</b> and flip it on<br />
  <b>3)</b> restart discord once so the stack guard badge turns green in plugin settings
</p>

> [!TIP]
> reward claiming stays 100 percent manual inside discord quests ui so captchas and claim dialogs never get messed with

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/settings.png" width="24" align="absmiddle" alt="Settings" />
  &nbsp;Settings
</h2>

| Option | Default | What It Does |
| :--- | :---: | :--- |
| **Auto Start** | `On` | automatically accepts available quests with human jitter |
| **Auto Complete** | `On` | completes enrolled quests quietly in the background |
| **Parallel Execution** | `On` | runs all active quests at once on offset clocks instead of one by one |
| **Auto Fetch Quests** | `On` | checks in the background every 30 to 42 minutes for newly dropped quests |
| **Show Notifications** | `On` | shows toast popups when quests enroll or finish |
| **Show Progress Bar** | `On` | updates discord quest bars and embeds with live progress |
| **Complete Video Quests Quicker** | `Off` | uses elapsed time since enrollment to skip ahead on video quests |
| **Make Mobile Video Quests Desktop Compatible** | `Off` | lets mobile video quests run from desktop |
| **Allow Desktop V2 Fallback** | `Off` | allows desktop v2 heartbeats when no console or activity task exists |
| **Debug Mode** | `Off` | prints extra runner logs into devtools console |

<br />

<h2 align="center">
  <img src="https://img.icons8.com/fluency-systems-filled/48/d8dce3/folder-invoices.png" width="24" align="absmiddle" alt="Project Files" />
  &nbsp;Project Files
</h2>

```text
QuestCompleter/
├── index.tsx        plugin entry status panel flux listeners and patches
├── completion.ts    enrollment queue parallel scheduler and quest button hooks
├── runners.ts       video play heartbeat and activity achievement runners
├── helpers.ts       quest store lookup stack sanitizer and smart task router
├── native.ts        hardened electron ipc proxy bridge for activity quests
├── settings.ts      reactive plugin settings and rate limit cooldown storage
├── types.ts         shared typescript interfaces and task constants
├── styles.css       settings status panel styling
└── README.md
```

<br />

<div align="center">
  <p>
    made by <b>@kon</b>
    <br />
    if discord breaks a patch after an update just open an issue or drop a pr
  </p>
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:d8dce3,20:8d94a0,55:2b2f38,100:0d0e12&height=110&section=footer" width="100%" alt="QuestCompleter Footer" />
</div>
