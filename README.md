# Sight Flash

Bass-first sight-reading flash coach: one note on a staff, play it into your audio interface, get scored.

No login. No backend. Web Audio pitch detection (YIN) with a ~220 ms sustain window so bass DI is less twitchy.

## Run

```bash
git clone https://github.com/alexonov/sight-flash.git
cd sight-flash
npm install
npm run dev
```

Leave that terminal open. Open the printed URL (usually `http://127.0.0.1:5173`). Mic access needs **localhost** or **HTTPS** — plain `file://` will not get a reliable device list.

If you copied this folder from the Cursor Agent Store instead of cloning, use the same `npm install` / `npm run dev` from that copy. Copy **out** of a read-only or symlink-restricted mount first if `npm install` fails with `EPERM`.

`ERR_CONNECTION_REFUSED` means Vite isn’t running on your machine — start `npm run dev` locally; a server on a cloud agent does not bind your Mac’s `127.0.0.1`.

### Pick HX Stomp

1. Plug in **HX Stomp** (USB).
2. Quit or disable exclusive mode in **Bitwig** / **HX Edit** if the device is locked.
3. In the app, click **Refresh devices**.
4. Choose **HX Stomp** (or your interface) in **Input device**.
5. Grant microphone permission when the browser asks.

### Two-minute first session

1. Leave **Clef** on **Bass**, range around **E1–G3** (defaults).
2. Hit **Start**.
3. Play the shown note into the Stomp DI / input the browser is hearing.
4. Hold ~¼ second — green flash = correct, red = miss; next note appears.
5. Watch **score / streak** and the **detected** readout if something feels off (wrong device, exclusive audio, too quiet).

### Tutor mode (default)

Open the page and press **Start**: the tutor picks the notes, so there is nothing to set.

- **Note ladder**: naturals from the open E upward (E F G on the E string, then the A string …) up to G3,
  then the sharps and flats. You start with three notes; the next one unlocks when every unlocked note is
  known: over its last 15 tries at least 10 tries, 90 % right and a median right-answer time of 1.5 s or less.
  A new note is shown with its name and string/fret for its first three appearances and comes up about 40 %
  of the time until you know it; the rest is "weakest first". Unlocks are worked out from the whole log, so a
  bad day never locks a note again.
- **Daily target**: *Minutes a day* (default 5) of actual answering time. When it is reached the page says
  today is done; you can keep going. The bar shows today's time, the notes and the day streak.
- Timeouts where the app heard no sound at all do not count against a note (that is a level problem: run the
  sound check).
- Everything is worked out from the attempt log, so the log backup covers the tutor's progress too.

**Free practice** (Mode menu) brings back the range, sharps/flats, next-note and start-test settings.

### Sound check (before practising)

**Sound check** opens a panel that listens without scoring or logging anything:

- a level meter (bar = average level, tick = peak, line = the quietest level the detector hears);
- a plain verdict: no signal, too quiet, clipping, level fine but no clear pitch, or the note it hears;
- **clarity**: how clean the pitch looks to the detector (it needs 88%);
- a list of notes to play (open strings, the low E-string notes, higher notes) that turn green once heard;
  a wrong note shows what was heard instead, e.g. "an octave high".

A small level meter also sits next to *detected* during practice.

### Keeping the practice log safe

The log lives in the browser (IndexedDB) and the app asks the browser to keep it (persistent storage).
On desktop Chrome/Edge, **Progress & log → Keep a copy in a file…** picks a JSON file the app rewrites
after every attempt. After a restart Chrome asks once more for access: click **Reconnect log file**. If the
browser's copy was cleared, reconnecting restores it from the file. On a phone, use **Export log** now and then.

`npm run check:sound` runs the sound check headless on synthetic plucks (loud and too quiet);
`npm run check:tutor` seeds a log and checks unlocks, the daily target and the first tutor note.

### Controls

| Control | What it does |
| --- | --- |
| **Sharps & flats** | On: include ♯/♭ in the random pool (default). Off: naturals only in the chosen range. |
| **Note names** | **Always show** the letter under the staff, or **Only after attempt** (hidden until correct/miss feedback). |
| **Reset score** | Clears score / streak / tried (asks to confirm). Does not stop the session. |
| **MIDI out** | Optional Web MIDI note-on/off of the detected pitch (Chrome). Off by default. |
| **Bass guitar** | On (default): range lists only notes a 4-string bass can play (open E to 24th fret), each labelled with where to play it, e.g. "G2 · E string, fret 3"; notes are drawn an octave up, as bass books write them. Off: any range, concert pitch, treble clef allowed. |
| **Next note** | **Random** or **Weakest first** (notes you miss or read slowly come up more often). |
| **Start with test** | Each session opens with every note in the range once, in random order. This test is the progress measure: it is the same whichever next-note rule you use. |
| **Progress & log** | Test results per session, your weakest notes, and **Export / Import log** (JSON) to move the log between devices. |

Prefs are saved in `localStorage` (`sight-flash-prefs`). Every attempt is logged in IndexedDB on this device: note, the chance it had of being picked, what was played, correct, time to answer (8 s = too slow).

## Scripts

| Command | What |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | Production build → `dist/` |
| `npm run preview` | Serve the build |
| `node scripts/smoke.mjs` | Offline pitch/note smoke (no mic) |

## Stack

Vite + vanilla JS. Pitch → MIDI note for judging is built in. Optional Web MIDI output is included and off by default.

## Honest limits

- Monophonic detection only.
- One flash-card note at a time (no scrolling scores).
- Browser pitch tracking is “good enough,” not a tuner lab.

## License

MIT — see [LICENSE](./LICENSE).
