# Heron

Heron is the parcel tracking service. It polls the carriers and stores each
scan event. Other services read events from its queue.

## Facts

- Listens on port 7420.
- Owner: Priya Nair.
- Keeps scan events for 18 months, then deletes them.
