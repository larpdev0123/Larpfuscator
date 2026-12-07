-- Type syntax is erased by the compiler; runtime behavior should match Luau.
type Pair<T> = { first: T, second: T? }
export type Box<T> = { value: T }
type Mapper<T...> = (T...) -> (...any)
type Accessor = { read value: number, write value: number }
local function identity<T>(value: T): T
 return value
end
local pair: Pair<number> = { first = identity(7), second = (8 :: number) }
print('typed', pair.first, pair.second)

local vars = {}
vars.foo = function(...) return ... end
local x,y,z=vars.foo(1,nil,3)
print('returns',x,y,z)
local items = {10,20,30}
local sum = 0
for i, v in ipairs(items) do
 if i == 2 then continue end
 sum += v
end
print('sum',sum)
local fns = {}
for i=1,3 do fns[i]=function() return i end end
print('closure',fns[1](),fns[2](),fns[3]())
local tab = {count=0}
local function get() tab.count+=1 return tab end
get().x = 1
get().x += 2
print('compound',tab.x,tab.count)
local a = `value {sum}`
print('interp',a)
local function obj() return {name='ok', foo=function(self,a) return self.name,a end} end
print('method',obj():foo('yes'))
local t={}
local i=0
repeat i+=1 local k=i t[i]=function() return k end until i==3
print('repeat', t[1](), t[2](), t[3]())
local t = {a=1,b=2}
local list = {}
for k,v in t do list[k]=v end
print('generic',list.a,list.b)
local function mult() return 1,nil,3 end
local x={0,mult()}
print('table',#x,x[1],x[2],x[3],x[4])
local function fmt(...) print('varargs',select('#',...),...) end
fmt(0,mult())
local ok,a,b,c=pcall(mult)
print('pcall',ok,a,b,c)
local callbacks={}
for i, v in ipairs({11,22,33}) do callbacks[i]=function() return i,v end end
for _,f in ipairs(callbacks) do print('forclosure',f()) end
local objs={}
for i=1,3 do local c=i; if i==2 then continue end objs[i]=function() return c end end
print('continue',objs[1](),objs[3]())
local s=0
for i=1,3 do for j=1,3 do if j==2 then break end s+=i*j end end
print('break',s)
local o={x=1}
local function swap() return 2,3 end
local a,b=0,0
a,b=swap()
print('assignment',a,b)
print('logical',false or 4, 0 and 5, nil or 3)
local n=0
local function f() n+=1 return n end
local t={}
t[f()],t[f()]=f(),f()
print('sideeffects',n,t[1],t[2],t[3],t[4])
local a={10,20}; local i=1
i,a[i]=2,100
print('overlap',i,a[1],a[2])
local calls={}; for i=1,3 do local n=i; calls[i]=function() return n end end
print('capture',calls[1](),calls[2](),calls[3]())
local t2 = {a=1,b=2}
local mt = {__iter=function() return next,t2 end}
local s=0
for k,v in setmetatable({},mt) do s+=v end
print('iter',s)
local success, err = pcall(function() error('oops') end)
print('error',success, type(err))
local function gen() coroutine.yield(1,nil,3) return 9 end
local thread=coroutine.create(gen)
print('yield',coroutine.resume(thread))
print('resume',coroutine.resume(thread))
