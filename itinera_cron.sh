#!/bin/bash
DC="docker compose -p tripleperformance_prod -f /var/www/tripleperformance_docker/docker-compose.prod.yml exec -T itinera"

$DC npm run import:ephy
$DC npm run import:eiq
$DC npm run import:hrac
$DC npm run import:seed-varieties
$DC npm run import:phyto-prices
$DC npm run import:fertilizer-prices
$DC npm run import:fertilizer-price-history
$DC npm run import:gnr-prices
