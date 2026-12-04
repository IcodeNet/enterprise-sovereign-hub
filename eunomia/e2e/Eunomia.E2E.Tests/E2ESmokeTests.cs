using System.Net;
using System.Text;
using System.Text.Json;
using Eunomia.E2E.BlackBox;
using Eunomia.E2E.Harness;

namespace Eunomia.E2E.Tests;

public sealed class E2ESmokeTests
{
    [Fact]
    public async Task PortfolioScenario_UsesPortfolioIntentContract()
    {
        var responsePayload = JsonSerializer.Serialize(new ChatResponse(
            "Projected monthly interest: £123.45",
            "portfolio",
            "getPortfolioOptimisation"));

        using var http = new HttpClient(new FakeHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(responsePayload, Encoding.UTF8, "application/json"),
        }))
        {
            BaseAddress = new Uri("http://localhost:8787"),
        };

        var environment = new EunomiaEnvironment
        {
            ApiBaseUrl = new Uri("http://localhost:8787", UriKind.Absolute),
            CustomerToken = "demo-customer-001",
        };

        var runner = new ScenarioRunner(new EunomiaApiClient(http), environment);
        var result = await runner.RunPortfolioOptimiserPromptAsync();

        Assert.Equal("portfolio", result.Intent);
        Assert.Equal("getPortfolioOptimisation", result.ToolCalled);
        Assert.Contains("Projected monthly interest", result.Reply);
    }

    [Fact]
    public async Task HealthCall_UsesHealthEndpoint()
    {
        using var http = new HttpClient(new FakeHandler(request =>
        {
            if (request.RequestUri?.AbsolutePath == "/health")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("ok", Encoding.UTF8, "text/plain"),
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }))
        {
            BaseAddress = new Uri("http://localhost:8787"),
        };

        var client = new EunomiaApiClient(http);
        var health = await client.HealthAsync();
        Assert.Equal("ok", health);
    }

    private sealed class FakeHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, HttpResponseMessage> _handler;

        public FakeHandler(Func<HttpRequestMessage, HttpResponseMessage> handler)
        {
            _handler = handler;
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return Task.FromResult(_handler(request));
        }
    }
}