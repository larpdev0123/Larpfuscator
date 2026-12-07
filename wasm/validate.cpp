// Copyright (c) Luau contributors. All rights reserved.
// Minimal, non-executing syntax validation bridge for the official Luau compiler.
#include "lua.h"
#include "lualib.h"
#include "luacode.h"

#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>

extern "C" const char* validateScript(const char* source)
{
    static std::string error;
    error.clear();

    std::unique_ptr<lua_State, void (*)(lua_State*)> state(luaL_newstate(), lua_close);
    if (!state)
    {
        error = "Unable to initialize Luau validation runtime";
        return error.c_str();
    }

    size_t bytecodeSize = 0;
    char* bytecode = luau_compile(source, strlen(source), nullptr, &bytecodeSize);
    if (!bytecode)
    {
        error = "Luau compiler failed to allocate bytecode";
        return error.c_str();
    }

    const int status = luau_load(state.get(), "=source", bytecode, bytecodeSize, 0);
    free(bytecode);
    if (status != 0)
    {
        size_t length = 0;
        const char* message = lua_tolstring(state.get(), -1, &length);
        error = message ? std::string(message, length) : std::string("Luau syntax validation failed");
        return error.c_str();
    }

    return nullptr;
}
