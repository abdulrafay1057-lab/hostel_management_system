const passwordCharacterCount = (value) => typeof value === 'string' ? Array.from(value).length : -1;

const isNewPasswordValid = (value) => {
    const length = passwordCharacterCount(value);
    return length >= 15 && length <= 128;
};

// Login keeps accepting legacy short passwords while bounding work and input size.
const isLoginPasswordValid = (value) => {
    const length = passwordCharacterCount(value);
    return length >= 1 && length <= 1024;
};

module.exports = { passwordCharacterCount, isNewPasswordValid, isLoginPasswordValid };
