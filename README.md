# Ronchin US App

Application web pour l'équipe US Ronchin (D6) : entraînements, présences, matchs, statistiques, badges et gamification. Monorepo npm workspaces — `apps/api` (NestJS + TypeORM + PostgreSQL) et `apps/web` (React 19 + Vite).

## Développement local

```bash
npm install
docker compose up -d postgres   # base de données seule, pour le dev
npm run dev:api                 # apps/api sur http://localhost:3001
npm run dev:web                 # apps/web sur http://localhost:5173 (proxy /api -> 3001)
```

Créer un premier compte coach :

```bash
cd apps/api
SEED_COACH_EMAIL=toi@exemple.fr SEED_COACH_PASSWORD='...' npm run seed:coach
```

## Build & déploiement Docker

L'app tourne en deux images distinctes derrière nginx (voir `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/web/nginx.conf`) :
- `api` — NestJS, sert `/api/*`. Inclut Google Chrome (Playwright, `channel: 'chrome'`) pour la synchronisation automatique du calendrier FFF (`fff-sync`) — vérifié en lançant réellement un navigateur et en naviguant vers une page dans l'image buildée, pas seulement en confirmant que le build passe.
- `web` — build statique React servi par nginx, qui reverse-proxy `/api/*` vers le service `api` (même rôle que le proxy Vite en dev).

```bash
docker compose up -d --build
```

> Les scripts CLI ponctuels (`seed:coach`, etc.) reposent sur `ts-node`, une devDependency absente de l'image de production allégée — lance-les depuis ta machine (`cd apps/api && npm run seed:coach`) plutôt que via `docker compose exec`, en pointant `DB_HOST`/`DB_PORT` vers la base exposée (`localhost:5434` en local).

## Pipeline CI/CD

Sur chaque push/PR vers `main`, `.github/workflows/main.yml` orchestre :

- **Linter & Tests** — typecheck + tests + build API, lint + build web
- **Secret Scanning** (Gitleaks), **SAST** (Semgrep), **SCA** (`npm audit`), **IaC** (Checkov sur les Dockerfiles/compose)
- **Docker Build & Scan** — build des deux images, scan Trivy (CRITICAL/HIGH bloquant, exceptions dans `.trivyignore`), SBOM, publication sur GHCR
- **Load Testing** (Siege), **DAST** (OWASP ZAP), **E2E** (Cypress — smoke test golden path : connexion, accueil, navigation Entraînements/Matchs)
- **Deploy Staging** — déploiement SSH sur le VPS (voir checklist ci-dessous)

Hors de ce DAG, sur les pull requests :

- **Relecture IA** (`claude-review.yml`) — Claude relit chaque PR (hors brouillons et forks) et commente le diff : bugs de logique, contrôle d'accès, requêtes, tests manquants.
- **@claude** (`claude.yml`) — mentionner `@claude` dans une PR ou une issue pour poser une question ou demander une modification. Réservé au propriétaire et aux collaborateurs.

Hors de ce DAG, sur `main` : **correction automatique de la CI** (`claude-ci-fix.yml`). Quand la pipeline échoue sur `main` (passage nocturne ou push), Claude lit les logs et ouvre une PR (label `ci-auto-fix`) : un correctif s'il en existe un, sinon une exception documentée dans `.trivyignore` ou `check-audit.py` si la faille n'est pas atteignable. Faille atteignable sans correctif ou échec passager : une issue au lieu d'une PR. Jamais de push direct sur `main`. L'agent n'a aucun shell et ses modifications passent des contrôles déterministes avant publication (détail en tête du workflow).

Mise en place (une fois) : installer l'application GitHub [Claude](https://github.com/apps/claude) sur le repo, lancer `claude setup-token` en local, puis enregistrer le jeton dans le secret `CLAUDE_CODE_OAUTH_TOKEN` (`gh secret set CLAUDE_CODE_OAUTH_TOKEN`). La consommation est décomptée de l'abonnement Claude, sans clé API facturée à l'usage.

### Exceptions de sécurité documentées

- **~48 CVE Debian** dans l'image `api` — dépendances (perl, glib, ncurses, util-linux, python3, curl, libtiff, libldap, libssh2...) que le paquet `.deb` de Google Chrome installe lui-même via ses propres `Recommends:`, indépendamment de ce que le Dockerfile installe explicitement. Aucune n'est un chemin d'attaque atteignable : le scraper FFF ne visite qu'un seul domaine fixe et de confiance, en headless pur, sans jamais traiter de fichier, de connexion LDAP/SSH ni d'image TIFF fournis par un tiers. Documentées et ignorées dans `.trivyignore`.

### État connu au premier run

- **Deploy-Staging** est actif — VPS configuré, secrets SSH en place (voir checklist ci-dessous, déjà faite).

## Checklist : activer le déploiement automatique sur le VPS

1. **Swap** (le VPS cible fait 4 Go de RAM, partagés avec un autre site — de la marge, mais le swap reste une assurance peu coûteuse) — sans ça, un pic mémoire (Chrome, lancé par le scraper FFF) risque de faire tomber n'importe quel processus sur la machine, pas forcément le bon :
   ```bash
   sudo fallocate -l 2G /swapfile
   sudo chmod 600 /swapfile
   sudo mkswap /swapfile
   sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab   # persiste au redémarrage
   ```
2. Sur le VPS : installer Docker + Docker Compose, puis cloner le repo dans `/opt/ronchin-us-app`.
3. Sur GitHub (Settings → Secrets and variables → Actions), ajouter :
   - `STAGING_SSH_HOST`, `STAGING_SSH_USER`, `STAGING_SSH_KEY` (clé privée SSH dédiée, accès en écriture sur `/opt/ronchin-us-app` uniquement)
   - `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (`openssl rand -hex 64` chacun) et `WEB_APP_URL` (URL publique réelle du site) — lus par `docker-compose.staging.yml`
   - `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (notifications push — génère une vraie paire avec `npx web-push generate-vapid-keys` depuis `apps/api`, ne réutilise pas celle du dev local)
4. Une fois testé et stable, retirer `continue-on-error: true` de `.github/workflows/deploy-staging.yml` pour que la pipeline échoue vraiment si le déploiement casse.

> **Notifications push** — sur iPhone, elles ne fonctionnent que si l'app est installée sur l'écran d'accueil (PWA), et uniquement à partir d'iOS 16.4 ; ce n'est pas un bug, c'est une limitation de Safari.

> `docker-compose.staging.yml` limite déjà la RAM de chaque conteneur (`mem_limit` — 1 Go pour `api`, 300 Mo pour `postgres`, 128 Mo pour `web`) : si le scraper FFF s'emballe, seul son propre conteneur peut en faire les frais, jamais un service d'un autre projet hébergé sur le même VPS (CarlaCréation, par exemple).
