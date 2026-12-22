-- The number in a packet's address (you+1@..., you+2@...). A sequence, so a
-- number is never given out twice, even after a packet is deleted: a late reply
-- to an old address must not land on a newer packet.
CREATE SEQUENCE "application_number_seq" START WITH 1;
