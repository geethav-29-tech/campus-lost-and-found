# CampusFind

CampusFind is a Sai University campus lost-and-found portal. Browse and filter reports, report lost or found items, and submit or review claims.

## Run locally

Requires Node.js 24. Run npm ci and npm start, then open http://127.0.0.1:5062. A local JSON store is used when no MongoDB URI is configured. Example reports are marked as demonstrations.

## Render and MongoDB

Use a Node web service, npm ci --omit=dev for the build, npm start to run, and /api/health for the health check. Set NODE_ENV to production, provide MONGODB_URI for the Atlas database, and generate a JWT_SECRET of at least 32 characters. Keep credentials in the hosting environment. Production health returns storage mongodb after the database is connected.

## Postman

Import postman/CampusFind.postman_collection.json. The local target is http://127.0.0.1:5062/api. To check a hosted service, set baseUrl to its URL with /api appended. Run the requests in order against a local or test database. The collection creates synthetic accounts and reports.

## Attribution

CampusFind adapts the CampusConnect reference implementation. This edition includes separate branding, a split hero layout, and independently configured storage and deployment.
