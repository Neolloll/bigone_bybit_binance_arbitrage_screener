# Crypto Exchange Price Comparison

A lightweight tool for comparing cryptocurrency prices across **BigONE, Binance, and Bybit**.

It helps you quickly find price differences between exchanges by showing which exchange currently has the lowest price for the same trading pair.

## Features

- **Spot & Futures:** Compare both spot markets and USDT perpetual futures.
- **Multiple Exchanges:** Compare all three exchanges or select any two.
- **Price Differences:** See the spread between the highest and lowest prices for each pair.
- **Cheapest Exchange:** Quickly identify where each trading pair is currently cheapest.
- **Market Statistics:** View the number of shared pairs, the biggest spread, and how many pairs are cheaper on each exchange.
- **Activity Filtering:** Filters out inactive trading pairs to focus on recently traded markets.
- **Token Verification:** Checks token names across exchanges to reduce incorrect matches between similarly named coins.
- **Manual Refresh:** Update market data whenever needed.

## How It Works

The tool retrieves public market data from the selected exchanges, matches compatible USDT trading pairs, and compares their prices.

Only pairs that pass the matching and activity checks are displayed.

## Requirements

- [Node.js](https://nodejs.org/)
- Internet connection

## How to Run

1. Download or clone this repository.

2. Open a terminal in the project folder.

3. Start the local server:

   ```bash
   node server.js
   ```

4. Open [http://localhost:8080](http://localhost:8080) in your browser.
   Or use .bat files&#x20;

## Important

This is a market-monitoring and price-comparison tool, **not an automated trading bot**. It does not execute trades or guarantee that displayed price differences can be captured as profit.

Prices are retrieved from public exchange APIs and may change quickly. Trading fees, liquidity, slippage, and execution delays are not included in the displayed spread.
