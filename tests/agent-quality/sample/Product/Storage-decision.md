# Where parcel records live

Status: accepted on 2026-04-16.

We keep parcel records in Postgres and drop the old document store. The main
reason was that support needs joins between parcels and invoices. Dana Reyes
wrote the proposal, and the platform group accepted it.

## What we gave up

Writes are slower for very large batches. We accepted this because batches run
at night.
