# Deploying WEEHS to Firebase App Hosting

Everything here needs a Google account and a payment method on the project. I can
prepare config and explain each step, but creating a cloud project and entering
credentials are yours to do — those are the two things that must not be delegated.

## Before you start

Decide the **data region** first. It cannot be changed after the Firestore
database is created, and moving later means exporting and re-importing every
record. `asia-south1` (Mumbai) is the assumption throughout this project, for
India DPDP Act residency.

## 1. Create the project

```bash
firebase login
firebase projects:create weehs-prod --display-name "WEEHS"
```

Then in the console (https://console.firebase.google.com):

- **Firestore Database** → Create → *Production mode* → region `asia-south1`.
  Production mode starts closed and our rules open exactly what should be open.
  Test mode is open to the world for 30 days, which for a system holding
  clinical records is not a starting point worth having.
- **Authentication** → Sign-in method → enable **Email/Password**.
- **App Hosting** → connect the GitHub repository.
- Upgrade to the **Blaze** plan. App Hosting and Cloud Functions require it.

Then register a Web App and copy its config — those values fill the
`REPLACE_ME` entries in `apphosting.yaml`.

## 2. Link the local repo

```bash
firebase use --add
```

Pick the project and give it the alias `default`. This writes `.firebaserc`,
which is gitignored: it names your project, and that is deployment
configuration rather than something every fork should inherit.

## 3. Create the secrets

Three values go into Cloud Secret Manager, not into the repository.

```bash
firebase apphosting:secrets:set weehs-master-secret
firebase apphosting:secrets:set firebase-api-key
firebase apphosting:secrets:set google-maps-api-key
```

**On the master secret.** Generate it, do not invent it:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

It is the root of the field encryption. Two consequences worth being blunt
about:

- **Lose it and every sealed field is permanently unreadable.** Incident
  narratives, injury records, probable cause. A database backup does not help —
  a restore returns the same ciphertext. Store a copy somewhere that is not this
  project and not this repository.
- **Rotating it is not a config change.** Every record sealed under the old
  secret must be re-encrypted first. There is no rotation tooling yet.

**On the Maps key.** Restrict it by HTTP referrer in the Cloud console before
deploying. It is readable in the browser by necessity; referrer restriction is
what stands between it and somebody else's bill.

## 4. Deploy the rules and indexes

Do this **before** the first app deploy. Rules are what makes Firestore refuse
a cross-tenant read, and an app serving traffic against default rules is open.

```bash
npm run rules:build
firebase deploy --only firestore:rules,firestore:indexes,storage
```

`rules:build` concatenates `rules/*.rules` into `firestore.rules`. Deploying
without it ships whatever was last built.

## 5. Deploy the app

App Hosting builds from the connected GitHub branch — pushing is the deploy.
For the first rollout, or to force one:

```bash
firebase apphosting:backends:create --project weehs-prod
```

The URL it prints is the live link.

## 6. Seed the first Admin

A fresh project has no members, and every screen requires one. The seed script
targets the emulator by default, so point it at the real project deliberately:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json \
NEXT_PUBLIC_FIREBASE_PROJECT_ID=weehs-prod \
node scripts/seed-admin.mjs
```

Change that password immediately. `scripts/seed-admin.mjs` uses a known default,
which is correct for an emulator and indefensible in production.

## What to verify after the first deploy

1. Sign in as the seeded Admin.
2. Open `/sites` — the register should load and the map should either show pins
   or say plainly that no Maps key is configured.
3. Report an incident. A reference number is allocated on save; if that fails,
   the counter transaction cannot reach Firestore.
4. Read it back. If the narrative shows as `enc:v1:…` rather than text, the app
   is sealing but cannot open — `WEEHS_MASTER_SECRET` is wrong or missing.
5. Sign in as a Site Admin and confirm another site's records are absent, not
   merely hidden.

## Known gaps at first deploy

- **No backup schedule.** Firestore PITR and scheduled exports are configured in
  the console and are not part of this repo. A compliance system without a
  rehearsed restore is a compliance system with one copy of the evidence.
- **No App Check.** Anyone who can read the public web config can call the API
  as an unauthenticated client. Rules still apply, but rate limiting does not.
- **The master secret has no rotation path.** See above.
- **Encryption is not zero-knowledge.** The server holds the keys in order to
  issue them. See `packages/crypto/src/escrow.ts` for exactly what that protects
  against and what it does not.
