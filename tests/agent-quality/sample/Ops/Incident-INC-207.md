# INC-207: carrier calls refused

For 41 minutes the biggest carrier refused our calls because we sent too many
at once. Labels were printed late, none were lost.

## Cause

Our carrier gateway had no limit on calls per second.

## Fix

The rate limiter patch for the carrier gateway. See the release list for the
version that contains it.
