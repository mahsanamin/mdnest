# Kestrel

Kestrel is the service that prints shipping labels. It takes a parcel record,
picks the carrier template and returns a PDF.

## Facts

- Listens on port 7410.
- Written in Go, one container per region.
- Owner: Tomasz Wrobel. Backup: Ana Lima.
- Dashboard: "Kestrel labels" in the metrics site.

## Deploy checklist

1. Freeze label templates in the admin page.
2. Run the template smoke check.
3. Roll the Oslo region first and wait 20 minutes.
4. Roll the other regions.
5. Unfreeze the templates.
