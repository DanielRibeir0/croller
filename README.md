# Croller

Servidor Node local para buscar trade ups automaticamente em skins de CS2 usando a [SteamWebAPI](https://www.steamwebapi.com/api/steam/documentation).

## O que ele faz

- inicia o scanner automaticamente ao subir o servidor
- consulta colecoes e precos
- separa skins por colecao, raridade e wear
- testa trade ups de `Mil-Spec Grade` para `Restricted`
- calcula custo, valor liquido com taxa, lucro esperado, ROI e chance de profit
- aceita lucro minimo em reais, por exemplo `R$ 0,01`
- mostra alertas no navegador apenas para oportunidades novas
- faz fallback para dados mockados se a API falhar

## Como rodar

1. Crie `.env` a partir de `.env.example`
2. Preencha `STEAMWEBAPI_KEY` se quiser usar a API real
3. Rode:

```bash
npm start
```

Abra:

```text
http://localhost:3000
```

## Variaveis de ambiente

```text
STEAMWEBAPI_KEY=coloque_sua_chave_aqui
PORT=3000
SCAN_INTERVAL_SECONDS=60
MIN_PROFIT_PERCENT=1
MIN_PROFIT_BRL=0.01
MARKET_FEE=0.15
CACHE_TTL_SECONDS=55
COLLECTION_CACHE_TTL_SECONDS=3600
OUTPUT_LIMIT=20
```

`MIN_PROFIT_BRL=0.01` significa que qualquer oportunidade com pelo menos 1 centavo de lucro esperado pode aparecer.

## Endpoints

```text
POST /api/scanner/start
POST /api/scanner/stop
GET  /api/scanner/status
GET  /api/opportunities
GET  /api/health
```

## Interface

O frontend tem:

- botao para iniciar busca automatica
- botao para parar busca
- area de status
- tabela de oportunidades

A tabela atualiza sozinha a cada 10 segundos.
