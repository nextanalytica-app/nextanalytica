-- The scheduler reads runs too (E10.2, E10.4): its fires in the last hour, and the open runs the watchdog checks.
GRANT SELECT ON run TO scheduler;
