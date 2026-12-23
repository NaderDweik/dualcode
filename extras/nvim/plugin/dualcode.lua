if vim.g.loaded_dualcode then return end
vim.g.loaded_dualcode = true
require("dualcode").setup(vim.g.dualcode or {})
