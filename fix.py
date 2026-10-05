import re

with open('dashboard.js', 'r', encoding='utf-8') as f:
    code = f.read()

# Fix getAuthHeader()
code = code.replace("headers: getAuthHeader()", "headers: { 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') }")

# Fix DELETE requests
code = code.replace("{ method: 'DELETE'}", "{ method: 'DELETE', headers: { 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') } }")
code = code.replace("{ method: 'DELETE' }", "{ method: 'DELETE', headers: { 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') } }")

# Fix PUT requests without content type
code = code.replace("{ method: 'PUT'}", "{ method: 'PUT', headers: { 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') } }")

# Fix PUT/POST requests with content type
code = code.replace("{ 'Content-Type': 'application/json'}", "{ 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') }")
code = code.replace("{ 'Content-Type': 'application/json' }", "{ 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('admin_token') }")

with open('dashboard.js', 'w', encoding='utf-8') as f:
    f.write(code)

print("Headers fixed!")
