# Online friend games

The game server behind Friend → Online on the website: one Cloudflare Worker, with one Durable Object per game.
It checks every move, keeps the clocks, decides the result and passes chat along. Chat is never stored; a game is
deleted 24 hours after it ends (or if nobody joins), or after 7 days without a move.

- `src/index.js` rooms, seats, clocks, chat
- `src/rules.js` the rules of chess, checked against the engine by `npm test`
- `src/chat.js` the word and link filter
- `../web/site/js/online.js` the browser's side of the connection

```bash
npm install
npm run dev               # http://localhost:8787, used by the site when it is opened on localhost
npm test                  # the rules against the engine, about 25 s
node test/rooms.mjs       # two players against the running server, about a minute
npm run deploy
```
