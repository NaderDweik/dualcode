-- DualCode for Neovim: the terminal CLI in a split, plus "send this to DualCode" from any buffer.
--   :DualCode [task]       open (or focus) the DualCode split; with text, sends it as a message
--   :'<,'>DualCodeAsk      send the selected lines, with their file and line numbers
-- Install: copy extras/nvim into your runtimepath, or with lazy.nvim:
--   { dir = "/path/to/dualcode/extras/nvim", config = function() require("dualcode").setup() end }
local M = { buf = nil, job = nil, opts = { cmd = "dualcode", width = 0.42 } }

local function open()
  if M.buf and vim.api.nvim_buf_is_valid(M.buf) then
    for _, win in ipairs(vim.api.nvim_list_wins()) do
      if vim.api.nvim_win_get_buf(win) == M.buf then vim.api.nvim_set_current_win(win); return end
    end
    vim.cmd("botright vsplit"); vim.api.nvim_win_set_buf(0, M.buf)
  else
    vim.cmd("botright vsplit"); vim.cmd("enew")
    M.job = vim.fn.termopen(M.opts.cmd, { cwd = vim.fn.getcwd(), on_exit = function() M.buf, M.job = nil, nil end })
    M.buf = vim.api.nvim_get_current_buf()
    vim.bo[M.buf].bufhidden = "hide"
  end
  vim.api.nvim_win_set_width(0, math.floor(vim.o.columns * M.opts.width))
  vim.cmd("startinsert")
end

-- Bracketed paste keeps a multi-line message as one message.
local function send(text)
  open()
  if M.job then vim.fn.chansend(M.job, "\27[200~" .. text .. "\27[201~\r") end
end

function M.setup(opts)
  M.opts = vim.tbl_extend("force", M.opts, opts or {})
  vim.api.nvim_create_user_command("DualCode", function(a) if a.args ~= "" then send(a.args) else open() end end, { nargs = "*" })
  vim.api.nvim_create_user_command("DualCodeAsk", function(a)
    local file = vim.fn.expand("%:.")
    local lines = vim.api.nvim_buf_get_lines(0, a.line1 - 1, a.line2, false)
    local q = vim.fn.input("Ask DualCode: ")
    if q == "" then return end
    send(q .. "\n\n@" .. file .. ":" .. a.line1 .. "-" .. a.line2 .. "\n```\n" .. table.concat(lines, "\n") .. "\n```")
  end, { range = true })
end
return M
