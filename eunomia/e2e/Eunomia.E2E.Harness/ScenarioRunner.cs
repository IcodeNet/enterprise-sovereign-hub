using Eunomia.E2E.BlackBox;

namespace Eunomia.E2E.Harness;

public sealed class EunomiaEnvironment
{
    public required Uri ApiBaseUrl { get; init; }
    public required string CustomerToken { get; init; }

    public static EunomiaEnvironment FromEnvironment()
    {
        var baseUrl = Environment.GetEnvironmentVariable("EUNOMIA_E2E_API_BASE_URL") ?? "http://localhost:8787";
        var token = Environment.GetEnvironmentVariable("EUNOMIA_E2E_CUSTOMER_TOKEN") ?? "demo-customer-001";
        return new EunomiaEnvironment
        {
            ApiBaseUrl = new Uri(baseUrl, UriKind.Absolute),
            CustomerToken = token,
        };
    }
}

public sealed class ScenarioRunner
{
    private readonly EunomiaApiClient _client;
    private readonly EunomiaEnvironment _environment;

    public ScenarioRunner(EunomiaApiClient client, EunomiaEnvironment environment)
    {
        _client = client;
        _environment = environment;
    }

    public Task<ChatResponse> RunPortfolioOptimiserPromptAsync(CancellationToken cancellationToken = default)
    {
        const string prompt = "I consent. Please optimise my portfolio as balanced with ISA";
        return _client.ChatAsync(_environment.CustomerToken, prompt, cancellationToken);
    }
}