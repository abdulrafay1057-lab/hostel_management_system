const generateBedLabels = (count) => {
    if (!Number.isSafeInteger(count) || count < 1) throw new TypeError('Bed count must be a positive safe integer.');
    const labels = [];
    for (let index = 0; index < count; index += 1) {
        let value = index + 1;
        let label = '';
        while (value > 0) {
            value -= 1;
            label = String.fromCharCode(65 + (value % 26)) + label;
            value = Math.floor(value / 26);
        }
        labels.push(label);
    }
    return labels;
};

module.exports = { generateBedLabels };
