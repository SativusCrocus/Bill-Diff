export function commodity(description: string) {
  return /\b(fresh|produce|proteins?|eggs?|beef|pork|chicken|turkey|shrimp|seafood|fish|salmon|tuna|lamb|veal|brisket|steak|bacon|meat|berries|apples?|lettuce|salad|broccoli|carrots?|onions?|avocados?|tomato(es)?|potato(es)?|spinach|bananas?|cucumbers?|cabbage|peppers?|oranges?|lemons?|limes?|grapes?|celery|kale|mushrooms?)\b/i.test(
    description,
  );
}
