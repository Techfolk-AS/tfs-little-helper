# Techfolks lille hjelper

En Slack-bot for små og store ting i Techfolk:

- Poste muligheter fra Techfolk CRM.
- Sende egendefinerte meldinger og faste påminnelser.
- Minne arrangører om å sjekke ventilasjon ved bookinger av Klubbhuset.

## Meldinger

Kjør **Send custom message** fra GitHub Actions med kanal-ID og melding. For rikere meldinger kan `payload` inneholde JSON fra Slack Block Kit Builder med `blocks` og valgfri `text` til varsler. De faste påminnelsene ligger også i [GitHub Actions](.github/workflows).

CRM bruker den samme Slack-appen. Bookingpåminnelsene kjører som en egen jobb i Google Cloud.

## Utvikling

Krever [Bun](https://bun.com) 1.4.5 eller nyere.

```sh
bun install --frozen-lockfile
bun run check
bun run format
```

`check` kontrollerer formatering, TypeScript og tester. `format` formaterer kode, JSON, YAML og Markdown med Buns innebygde formatterer.

For lokal tørrkjøring av bookingpåminnelsene: kopier `.env.example` til `.env`, fyll inn verdiene og kjør `bun run dev`.

Se [bookingpåminnelser](docs/klubbhus-ventilation.md) for oppsett og drift, og [Terraform](infra/README.md) for infrastruktur og automatisk utrulling.
