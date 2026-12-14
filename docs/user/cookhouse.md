# Using Cookhouse

## Get the desktop app

Download the installer for your computer from [Cookhouse releases](https://github.com/Arasuo/cookhouse-app/releases/latest). The two “Source code” archives are for developers. The desktop app includes everything you need to connect Codex. You can leave Terminal closed.

- **Mac with Apple silicon** — Open the Apple menu and choose **About This Mac**. If **Chip** starts with Apple M, download **Cookhouse-mac-arm64.dmg**. Open it, drag Cookhouse to Applications, then open Cookhouse there.
- **Mac with Intel** — If **Processor** says Intel, choose **Cookhouse-mac-x64.dmg** instead. Both Mac downloads require macOS 13 or later.
- **Windows** — Choose **Cookhouse-win-x64.exe** for an Intel or AMD 64-bit PC. Open the installer and follow the prompts, then find Cookhouse in Start.

### If your computer shows a warning

This early beta has no Apple Developer ID signature, Apple notarization or verified Windows publisher. Download only from the [Cookhouse release page](https://github.com/Arasuo/cookhouse-app/releases/latest). If you are unsure about a file, wait for a signed release.

- **Mac** — If macOS says the developer cannot be verified, first check where you downloaded the app. If you trust this copy, [Apple’s guide](https://support.apple.com/en-us/102445) explains the per-app **System Settings → Privacy & Security → Open Anyway** option after an attempted launch.
- **Windows** — Read [Microsoft’s guidance on unsigned apps](https://support.microsoft.com/en-us/windows/privacy/about-unsigned-apps). Your computer may block the installer. Follow your organization’s policy on managed devices.

Stop if your computer reports malware or damage. Leave your security protections on. Cookhouse never needs a password or keychain reset.

## Connect your first AI assistant

1. Give Cookhouse a moment to check your assistants, then click **Set up** beside **Codex**. Let Cookhouse download the tools it needs. An internet connection is required.
2. Choose **Open auth.openai.com** and sign in to a ChatGPT account with Codex access in your browser. You don’t need an API key for this option. If Cookhouse found a connected account already, you can skip this step.
3. Return to Cookhouse, choose **Open kitchen**, then **No project**. This gives the idea its own workspace. Skip importing existing projects for this walkthrough. If macOS offers developer tools, you can decline for this step.
4. Type an idea and press **Start cooking**. Try this one.

> Build a cozy reading tracker called Bookshelf. Let me add books, move them from Want to read to Finished, and set a yearly goal. Save everything locally and make sure the buttons work.

Cookhouse is free to download. Your AI provider's limits and charges still apply. Other providers can require extra setup. Your assistant may send prompts, project files and tool results to your provider and can change files you give it access to. On a new installation, **Auto-accept edits** lets Codex update your workspace without asking about each edit. You can change this from the permission control below your idea. Read approval requests before accepting them. Start with a fresh workspace and keep personal information and keys out of prompts.

## Use the kitchen

Start with **No project** for a fresh workspace. If an imported project is already open, press **Command-K** on Mac or **Ctrl-K** on Windows, then choose **New thread without a project**. If you already have a folder, choose **New project → Local folder**. Creating a new Git repository requires Git, and saving a commit requires a name and email in Git. You can switch workspaces before sending your idea.

The packaged beta uses your own computer by default. SSH server installation is unavailable in this release.

At **What do you want to build?**, describe your idea, select a signed-in coding agent and press **Start cooking** or the send arrow. The first ordinary message in an unused project makes your selected agent the head chef. Opening empty chats does not count. New threads in a previously used project open in regular chat. Each new **No project** thread starts a separate kitchen.

On a bigger build, the head chef aims to give three to five chefs separate jobs at once, or more when useful. A chef can take another assignment when one ends. A small task may need only the head chef. The number of agents depends on the work, your permissions, and the tools available to the chosen model. More agents can use more of your account allowance.

When you send an idea, the head chef opens the kitchen. Click the speech bubble to read the full conversation. When the team shares screenshots, images or an interactive result, click **Preview** to see them. Click a picture to enlarge it. Click **Usage** in the top right to see which providers report limits, how much you have left and when each limit resets. **Pause animations** stops movement while work continues.

Three stations open around the head chef for prep, cooking and baking. Each has a lead in the middle and two places for helpers. The plaques start with **Design**, **Engineering** and **Testing**. When a team gets a job, its plaque shows a specialty based on the assignment. **Waiting** seats use no AI credits. When a job can be split up, the lead can bring in helpers. The counters rearrange as more teams join. On narrow screens, scroll down to see each team.

A speech bubble above each active chef shows their current activity. **Thinking** means the chef is working without a more specific update. Hover over a counter to see the team’s assignment or click it to open the lead’s details. Click a mini chef to see their assignment, latest update and any reported file changes. **History** keeps previous assignments. Click the head chef or **Messages** to read replies, open files or find an earlier message. Use the floating message bar to ask a question or change direction. Approval requests and questions stay available in the kitchen.

## Updates and saved work

The desktop app stores its profile in `~/.cookhouse-app` on Mac or `%USERPROFILE%\.cookhouse-app` on Windows. A separate T3 Code installation keeps its own profile. Install newer versions manually from [Releases](https://github.com/Arasuo/cookhouse-app/releases). Quit the app before replacing it and back up important project folders.

## Optional web client for developers

Run `./cookhouse` on macOS or Linux, or double-click **Open cookhouse.command** on a Mac. Open the private pairing link printed in Terminal if prompted. The web launcher stores its own data in `~/.cookhouse`.

- If the browser does not open, use `./cookhouse --no-browser` and open the private pairing link printed by that server. Anyone with a usable pairing link can obtain access. Never put the link in an issue or a prompt.
- If port 4087 is already in use, return to the running tab or start with `COOKHOUSE_PORT=4088 ./cookhouse`.
- Control-C stops the server. Reopen it with the same home to recover saved work. To rebuild the interface explicitly, run `./cookhouse --rebuild`.

The launcher uses `~/.cookhouse` as its own data folder and listens on this machine only. It does not import your existing T3 database. Set `COOKHOUSE_HOME` to a separate absolute path to keep another installation independent. Each home needs its own server. Keep your computer awake while it works.

## Standalone kitchen

The rest of this guide covers the optional standalone kitchen. After adding a project, open the command palette and choose **Open standalone kitchen**. This mode uses its own workflow for planning, checking files and exporting results. Its model and spending controls apply only in this mode.

### Sign in once

From the gear, choose **Manage providers**. Connect Codex using ChatGPT or Claude Code using a Claude subscription. If you already have a supported CLI signed in, Cookhouse may discover it directly. You can start with one eligible account. A second account gives the kitchen another option for a review or a retry.

A model in a provider catalog may still be unavailable on a particular login. The kitchen filters out unsupported drivers, API-key accounts, custom endpoints, unusable subscription limits and CLI versions without the required controls. It never buys credits. An account can still consume a subscription allowance. You can see which model actually made each call by opening **Chefs**.

### Your first standalone idea

Describe the result in your own words. Start small enough to check the output yourself.

> We’re trying a Saturday book swap for the first time. Make an invitation, a simple tally sheet and a one-page volunteer script. We want to print everything at home.

1. Choose **Start cooking** or press Command-Enter on Mac or Ctrl-Enter on Linux. Your first idea creates a project automatically.
2. The head chef chooses the work, sets success criteria and calls in specialists when useful. Click a chef or open **Chefs** to see the current assignment, dependencies, previous assignments and model calls.
3. Open **Verified files** when the work completes. **File checks** shows what actually ran. **Review findings** shows the independent assessment. **Research sources**, **Calculations** and **Messages** appear when relevant.
4. Choose **New idea** to continue with that project. Choose **New kitchen** from the project menu to start independently. Each project can run one idea at a time. Several projects can work at once.

A mini chef who finishes an assignment can move to another station or a concurrent kitchen. A green heart marks a helping shift. The helper gives the recipient and their lead a concrete contribution without taking ownership of their files. If there is no useful assignment, eligible model or spare budget, the chef leaves the floor and remains in the roster. The kitchen never animates someone as working just to fill space.

## Give the chefs material

Use the paperclip or drop up to four UTF-8 text files into the idea box, up to 256 KiB total. A brief, Markdown, CSV, TSV or a JSON array of records works well. Text in screenshots, PDFs and office binaries must be supplied separately. Remove secrets and private information you do not want the model providers to see.

For a table, say which measure to use and what you want to compare. The table tool can filter by one exact value, group on one column and count rows, total numeric values, calculate the mean and find the smallest and largest values. It works over the complete table, up to 5,000 rows, 80 columns and 100 groups. Blank numeric cells are excluded from the average. **Original details** preserves the recorded inputs and result. A value marked ≈ is rounded for display.

### Optional connected documents

For an existing project, a user with operator and provider-management access can open **Kitchen settings → Connected documents → Find document servers**. Select a configured HTTP MCP server to browse its advertised text documents. Tick up to four and save. Use **Settings → Tools** in the advanced workspace to manage connections. T3 sign-ins also require the MCP gateway.

Only documents you select become available to chefs in subsequent ideas. Each can be up to 64 KiB. A read saves one copy for that idea. Remove a selection and save to stop future reads. This does not erase an existing copy, previous output, or material already sent to a model. Servers exposing only tools or resource templates will have no eligible documents. No model can submit arbitrary MCP commands through this connection.

**Privacy.** Cookhouse sends your objective, relevant project context and needed material to the selected model providers. It stores work locally in the chosen home. Attaching a file or granting connected documents disables public web research for that idea unless you explicitly enable it again. With research enabled, public search terms can go to Wikipedia and Crossref and pages can receive HTTPS requests. The filters for obvious secrets are a precaution and can miss sensitive text. Keep secrets out of ideas, memory, reports and reference files.

## Change direction or stop

| Control                  | What happens                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Steer**                | Send a change to the head chef. The next planning or integration turn can adjust the team and work.                                                                          |
| **Pause** and **Resume** | Stop active calls and keep committed handoffs. Resume from the last saved step. Interrupted attempts still count toward the call limit.                                      |
| **Cancel**               | Stop the entire idea, including nested assignments. Published drafts remain inspectable in **History**.                                                                      |
| **Retry**                | Continue blocked work after fixing a connection or another missing prerequisite. A matching subscription coming back can resume a provider wait automatically.               |
| **Reuse idea**           | Start another attempt from the earlier wording. Reattach any inputs you still need.                                                                                          |
| **Memory**               | Record a lasting project preference or correct an earlier note. Notes show their origins and distinguish assumptions, observations, decisions, lessons and reviewed results. |

The gear opens model preferences and limits. Defaults allow 3 parallel calls, 18 chefs including the head and reviewer, 4 delegation levels, 48 model calls, 2 retries per task and 45 minutes per idea. One helper shift also spends a call. Preserve at least one review slot for substantial work. Project settings normally apply to the next idea. You can also select a model for a particular chef’s next call. Exact pins must be available. **Automatic** removes a pin. Hard price or token ceilings cannot be guaranteed by the current subscriptions. A request with such a ceiling blocks before a model call.

## Take your work with you

- Choose **Download** under **Verified files** for a single file. For several files, choose **Download ZIP** and unpack the archive before opening anything. This preserves the folder structure, so pages can find their images, scripts and styles. You can do this with read access alone.
- **Open** shows a safe preview. **View source** and **Copy text** let you inspect the original. HTML preview disables scripts. To use an interactive app, review the source, download it or export the whole set and open the included HTML entry file. Keep related files together.
- **Save PDF** prints a verified Markdown, text or HTML document on A4 using an isolated browser. Chromium may need to be downloaded on the first browser check. A print check measures rendered content and page count. Inspect layout before making many copies.
- **Export files** creates a separate worktree and branch in a Git project, or a new subfolder under `cookhouse/` for a plain directory. The success message gives the location. Existing files and uncommitted changes stay untouched. Repeating an identical export preserves your edits. To retire the export, back up changes you want, then remove that separate worktree and branch with your Git client, or move the dedicated plain folder to the trash.
- A draft can be inspected or downloaded as a draft. A brief conversational **Result** can be answered in one call without a separate review. **Verified** means the recorded checks passed and an independent reviewer accepted the stated criteria. It cannot guarantee factual accuracy, security, market demand or fitness for deployment.

## If something stops

Open the latest idea and read its status. A missing login, a quota limit, denied access, a failed browser installation or an exhausted budget needs a different response. Reconnect the account or choose another eligible model where appropriate. If work reached its limit or failed repeated checks, inspect the saved drafts and findings before reusing the idea with a narrower scope.

**Kitchen settings → Advanced workspace** opens the underlying T3 workspace for threads, Git, providers and more specialized tooling. Its own permissions and provider settings apply there. Use **Open standalone kitchen** in the command palette to return. For engineering details, see the [architecture](../COOKHOUSE-ARCHITECTURE.md).
