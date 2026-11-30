# Edith Lite

**Drop in your talking clip. Get back the clean take.**

Edith Lite cuts the dead air and long pauses out of your talking-to-camera videos, finds every line you said twice and keeps your last clean take, then puts it all back together. It runs on your own computer. Nothing is uploaded, and you don't need an account.

![Edith Lite editing a real 10-minute take](docs/img/edith-lite.gif)

It's the quick, cut-down version of **Edith edit**, the app I use to edit my reels. Want captions, colour, music and 9:16 too? **The full Edith edit is free on GitHub:** [github.com/EasyAIHenry/edith-edit](https://github.com/EasyAIHenry/edith-edit).

## What it did to a real take

I filmed a short reel script in two files. It took me 10 minutes 43 seconds of talking: false starts, "one more time", a full restart from the top, and long pauses while I checked my notes. I dropped both files in.

| | Raw | After Edith Lite |
|---|---|---|
| Length | 10:43 | 0:49 |
| Pauses over 0.3 s | 132 (45 of them over 2 s) | none (longest 0.26 s) |
| Lines spoken | 113 | 10, the last clean read of each |
| Time it took | | 2 min 16 s on a Mac mini (M6), offline |

![Before and after](docs/img/before-after.jpg)

## Install

**Mac** (Apple silicon or Intel). Paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/EasyAIHenry/edith-lite/main/install.sh | bash
```

It installs `ffmpeg`, `whisper-cpp` and `node` with [Homebrew](https://brew.sh) if you don't have them (it asks before installing Homebrew), downloads Edith Lite into `~/.edith-lite`, downloads the speech model (190 MB, checked against its published fingerprint) and opens the app. Read [install.sh](install.sh) first if you like. It's short.

**Windows 10/11** (beta, not yet tested on a real PC). Paste this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/EasyAIHenry/edith-lite/main/install.ps1 | iex
```

## Use it

```bash
edith-lite
```

Your browser opens on a local page. The first time, you make a free account: your email, your Instagram or TikTok @ if you like, and the folder where your projects are saved. The account stays on your computer, and making it adds you to the Edith updates list. Then drop one clip or a few takes in. You can also hand it the files straight away:

```bash
edith-lite take1.mp4 take2.mov
```

The finished video is saved in your projects folder (`~/Movies/Edith Lite/` unless you chose another, Windows: `Videos\Edith Lite`), one folder per edit, named `<your clip> (Edith Lite).mp4`. Your original files are never changed.

No window, just the terminal (it asks for the free account in the terminal the first time):

```bash
edith-lite --headless my-take.mp4
```

| Option | What it does |
|---|---|
| `--pace natural` | Leaves pauses up to 0.55 s instead of 0.3 s |
| `--careful` | Only cuts a retake when the words are clearly said again |
| `--keep-colour` | Leaves flat "log" footage (DJI D-Log and similar) as filmed |
| `--out <folder>` | Saves somewhere else |

## What each step really does

Every cursor you see on screen stands for a real step. Nothing is drawn that the app did not do.

| On screen | Underneath |
|---|---|
| **assemble** lays the clip down | Reads each file with ffprobe, puts several takes in the order they were filmed, and checks six frames for flat log colour |
| **watch take** runs along the voice | Measures the voice level every 10 ms to find each phrase, then transcribes it on your computer with [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Unclear stretches are listened to a second time on their own |
| **dead air** and **pauses** mark the gaps | Every silence between phrases is trimmed to about 0.3 s. Cuts only land in silence, so a word is never clipped |
| **bad takes** strikes lines out | Lines started and dropped, lines said again, "sorry, one more time" and the line before it, and whole reads restarted from the top. The last clean read always wins |
| **assemble** closes the gaps | The kept parts are joined. Every other cut gets a slight punch-in so jump cuts don't twitch |
| **export** runs along the timeline | Voice levelled to -14 LUFS, video rendered at your clip's own shape (up to 1080 on the short side) |
| **verify** ticks the checks | Reads the finished file back: right length, voice level, no pause left over 0.4 s, no line said twice, and the whole cut transcribed again and compared with the plan word by word |

## Where it falls short

- It cuts by the words it hears. When you say a line again in quite different words, it can't always tell which take is better, so a repeat can stay in. The finished video is checked for lines said twice, and the check tells you when one is left. Run it with `--careful` if it cut something you wanted.
- When a take stops halfway (you restart but never finish the new read), it keeps the first read.
- English speech only, one speaker. Music under your voice makes pauses look like sound, so fewer of them get cut.
- iPhone HDR clips are converted to normal video with Apple's own tone mapping on a Mac. So far that is tested on a test clip, not yet on real iPhone HDR footage. On Windows, HDR clips are exported without conversion and can look washed out.
- The full Edith fixes these with a connected Claude that reads the transcript and decides.

## Want more? The full Edith edit is free too

Captions word by word, colour, music and sound effects, 9:16 reframing, B-roll, and changing anything afterwards with one click or by asking Claude. It's a bigger download (its speech model is 1.6 GB). Install it with:

```bash
curl -fsSL https://raw.githubusercontent.com/EasyAIHenry/edith-edit/main/install.sh | bash
```

More at [github.com/EasyAIHenry/edith-edit](https://github.com/EasyAIHenry/edith-edit).

## Feedback and ideas

Something went wrong, or you want something added? [Tell us here](https://docs.google.com/forms/d/e/1FAIpQLSc6_lyPbn2wdg3OAjFOLWwE6lWTj7NBO5eCTVzUlwRCR3BvLA/viewform). Read and vote on what others asked for on the [Ideas board](https://github.com/EasyAIHenry/edith-lite/discussions/categories/ideas). It helps decide what goes into Edith next.

## Privacy and safety

- Your video and voice never leave your computer, and no one keeps your projects for you: they are in your own folder.
- Your free account is a small file on your computer (`~/.edith-lite/account.json`). When you make it, your email and the @ you typed are sent once to the Edith updates list, a Google Form run by Zero Context (Singapore), used only to tell you about Edith edit. Every email has an unsubscribe link. Nothing else is ever sent.
- The local page only opens from the link in your terminal (it carries a one-time key), so other websites can't use it.
- No npm packages. The app is plain Node.js plus ffmpeg and whisper.cpp.

## Remove it

```bash
rm -rf ~/.edith-lite "$(brew --prefix)/bin/edith-lite"
```

## For developers

```bash
git clone https://github.com/EasyAIHenry/edith-lite && cd edith-lite
npm test            # the cutting rules, on invented content
node cli.mjs        # run from the folder
```

The cutting rules are in [server/analysis.mjs](server/analysis.mjs), the steps in [server/engine.mjs](server/engine.mjs), the window in [app/](app/).

Made by Henry Chua ([@henrychua](https://www.instagram.com/henrychua/)), Zero Context.

**Licence:** [FSL-1.1-MIT](LICENSE.md). Free to use, change and share, including at work. You can't sell it or use it to build a competing product. Each version becomes MIT two years after its release. (Changed from MIT on 30 Nov 2026. Copies taken before that keep MIT.)

**Contributions:** outside code is not accepted for now. Issues and ideas are welcome.
