const inputs = [...document.querySelectorAll("input")];
const currency = document.querySelector("select");
const result = document.querySelector("strong");
const detail = document.querySelector("section span");
function calculate() {
  const values = inputs.map(input => input.valueAsNumber);
  if (!values.every(x => x >= 0.0001 && x <= 1e9)) {
    result.textContent = "Check all four values";
    detail.textContent = "Enter 0.0001 to 1,000,000,000 in each field.";
    return;
  }
  const [a, b, c, d] = values;
  const money = new Intl.NumberFormat("en-GB", {
    style: "currency", currency: currency.value, maximumFractionDigits: 6
  });
  const change = 100 * ((c / d) / (a / b) - 1);
  const percent = Math.abs(change).toLocaleString("en-GB", {maximumFractionDigits: 2});
  result.textContent = Math.abs(change) < 1e-10 ? "Same unit price" :
    (percent === "0" ? "Under 0.01" : percent) + "% " + (change > 0 ? "higher" : "lower") + " per unit";
  const price = x => x < 0.000001 ? "<" + money.format(0.000001) : money.format(x);
  detail.textContent = price(a / b) + " → " + price(c / d) + " per unit";
}
document.addEventListener("input", calculate);
document.querySelector("#reset").onclick = () => {
  inputs.forEach(input => input.value = input.defaultValue);
  currency.selectedIndex = 0;
  calculate();
};
calculate();
