var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.MapGet("/", () => Results.Ok(new { service = "eunomia-e2e-mock", status = "up" }));
app.MapGet("/health", () => Results.Text("ok"));
app.MapPost("/v1/chat", () => Results.Ok(new
{
    reply = "Projected monthly interest: £123.45",
    intent = "portfolio",
    toolCalled = "getPortfolioOptimisation",
}));

app.Run();
