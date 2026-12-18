import { Amount } from "./amount";
type LastQuote = {
  id: number;
  ticker: string;
  source: string | null;
  date: string | null;
  close: string | null;
  previousclose: string | null;
};
export function marketUpdate(
  quote: LastQuote,
  value: number | null | undefined,
  observed: Date,
) {
  if (!value || value < 0) return [];
  const date = observed.toISOString().slice(0, 10);
  const close = new Amount(value).toFixed(2);
  if (quote.date === date && quote.close === close) return [];
  let previousclose = null;
  if (quote.source === "data912" && quote.date) {
    const age = Date.parse(date) - Date.parse(quote.date);
    if (age === 0) previousclose = quote.previousclose;
    else if (age <= 4 * 86400000) previousclose = quote.close;
  }
  return [
    {
      ticker: quote.ticker,
      price: {
        instrumentid: quote.id,
        date,
        close,
        previousclose,
        observed,
        source: "data912",
      },
    },
  ];
}
