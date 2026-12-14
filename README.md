<img src="assets/icon.svg" width="72" height="72" alt="">

# Cookhouse

Describe an app in your own words. Watch a team of pixel chefs design, build and test it. Click any chef to see their assignment, then tell the head chef what you want to change.

**[Download the desktop beta](https://github.com/Arasuo/cookhouse-app/releases/latest)** · [Website](https://getcookhouse.vercel.app/) · [First project guide](docs/user/cookhouse.md) · [Contribute](CONTRIBUTING.md)

Cookhouse is an unofficial, independent fork of [T3 Code](https://github.com/pingdotgg/t3code/tree/b47ebe97a98920514570ba661fb1d92960a2efea). T3 Tools, Inc. has no affiliation with Cookhouse and does not endorse or maintain it.

![The Cookhouse desktop interface showing the head chef and three teams building a reading tracker with sample activity](landing/art/bookshelf.webp)

## Try Cookhouse

1. Download the installer for your computer from [Releases](https://github.com/Arasuo/cookhouse-app/releases/latest). On Mac, open the disk image and drag Cookhouse to Applications. On Windows, run the installer.
2. Click **Set up** beside **Codex**. Sign in with a ChatGPT account that has Codex access, then return to Cookhouse.
3. Choose **Open kitchen** → **No project**, enter an idea and click **Start cooking**.

> Build a cozy reading tracker called Bookshelf. Let me add books, move them from Want to read to Finished, and set a yearly goal. Save everything locally and make sure the buttons work.

You need internet access and a provider account. You can start with **No project** without installing T3 Code or typing terminal commands. Creating a new Git repository or using another provider may require extra tools.

**Early beta.** The Mac app has no Apple Developer ID signature or notarization. The Windows installer lacks a verified publisher signature. Your system may warn or block you. Read the [installation guide](docs/user/cookhouse.md) and download only from this project's releases. Updates are manual.

## What happens to my work?

The app stores its profile separately from T3 Code. New desktop profiles use **Auto-accept edits**. Codex can change workspace files without asking for each edit. Review any requests for broader access. Prompts, tool results and project context may go to your chosen AI provider. Start with a fresh project and keep secrets out of prompts.

Cookhouse is free. Your provider's charges and limits still apply. The head chef can use multiple agents for a larger project and handle smaller changes alone. Each active agent can use some of your allowance. Waiting chefs are placeholders.

## Open source

[MIT license](LICENSE) · [Upstream trademark policy](TRADEMARK.md) · [Report a bug](https://github.com/Arasuo/cookhouse-app/issues/new?template=bug_report.yml) · [Report a vulnerability privately](.github/SECURITY.md)

The desktop, web client, server and supporting packages are included here. The original project's mobile apps, hosted relay and official branding are outside this distribution.
