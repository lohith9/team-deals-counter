# Team Deals Counter

Two people walk up to a shop together and both pay less in Pi. They pay from the Pi Wallet they
already have: no app to install, no sign-in, no link to trust.

It runs on the shop's own computer as a SoloHost app in Pi Desktop.

1. The cashier starts an order. The screen shows the shop's wallet code and one exact amount per person.
2. Each person sends their own amount. The app reads Pi's public ledger, and the ring fills as payments land.
3. When everyone has paid, the team price unlocks.

These screens use simulated payments.

![One code to scan and one amount per person](docs/1-scan.png)

![Both have paid, so the team price is unlocked](docs/3-unlocked.png)

If the second person isn't there, the first can keep the seat for 24 hours under a short code, or pay the
difference and take the item alone.

**Your wallet is your loyalty card.** When the same wallet pays on another day, the shop sees the visit count.
The app keeps only a keyed fingerprint of the wallet, on the shop's computer.

## What it never does

- Hold, move or send Pi. It only reads the public ledger.
- Ask for a passphrase. If a secret is typed into the wallet setting, the app refuses it and says to remove it.
- Collect names, phone numbers or accounts, or send shop data to the maker.

The [privacy policy](PRIVACY.md) says exactly what is kept and where. It is also linked inside the app.

## Has it run for real?

Yes, on Testnet. On December 24, 2026 it ran inside Pi Desktop and confirmed two real Test Pi payments, both
sent by one tester. No shop uses it yet.

![The first real run, inside Pi Desktop](docs/5-real-run-in-pi-desktop.png)

## Install it

In Pi Desktop, open Discover SoloHost Apps, choose **Unlisted from URL** and enter `lohith999999/team-deals-counter`.
Start on Testnet, or leave the wallet empty to practice.

## Run the code

Needs Node.js 22.13 or newer. There are no packages to install.

    npm test
    OWNER_PIN=482910 npm start        # http://localhost:8080, practice only

Settings: `SHOP_NAME`, `SHOP_WALLET` (public address), `PI_NETWORK` (`testnet` or `mainnet`), `OWNER_PIN`, `DATA_DIR`, `PORT`.

`solohost/` holds the two files to paste into SoloHost. Not affiliated with Pi Network.
